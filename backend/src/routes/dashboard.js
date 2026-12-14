const express = require('express');
const { supabase } = require('../db/client');
const { requireRole } = require('../middleware/auth');
const { getJobsFeedStatus } = require('../services/feed');
const { getAllCredentialStatuses } = require('../services/integrations');
const { notifyAfterCommit } = require('../services/notifications');
const { validateVacatureForApproval } = require('../services/vacatureValidation');
const { logActivity } = require('../services/activityLog');
const { getDraftTitle } = require('../services/draftUtils');

const router = express.Router();

function formatActivityTitle(item) {
  const name = item.user_name || 'Iemand';
  const title = item.metadata?.title || '';
  switch (item.action) {
    case 'login': return `${name} is ingelogd`;
    case 'draft.created': return `${name} heeft '${title}' aangemaakt`;
    case 'draft.submitted': return `${name} heeft '${title}' ingediend`;
    case 'draft.approved': return `${name} heeft '${title}' goedgekeurd`;
    case 'draft.rejected': return `${name} heeft '${title}' afgewezen`;
    case 'draft.published': return `${name} heeft '${title}' gepubliceerd`;
    case 'draft.expired': return `${name} heeft '${title}' gesloten`;
    case 'draft.deleted': return `${name} heeft '${title}' verwijderd`;
    case 'draft.archived': return `${name} heeft '${title}' gearchiveerd`;
    case 'draft.unarchived': return `${name} heeft '${title}' teruggezet uit archief`;
    case 'user.created': return `${name} heeft ${item.metadata?.newUserName || 'een gebruiker'} toegevoegd`;
    case 'user.role_changed': return `${name} heeft een rol gewijzigd naar ${item.metadata?.newRole}`;
    case 'user.deleted': return `${name} heeft een gebruiker verwijderd`;
    case 'brand.updated': return `${name} heeft merkinstellingen bijgewerkt`;
    case 'profile.updated': return `${name} heeft profiel bijgewerkt`;
    case 'password.changed': return `${name} heeft wachtwoord gewijzigd`;
    default: return `${name}: ${item.action}`;
  }
}

function actionToStatus(action) {
  const map = {
    'draft.approved': 'approved',
    'draft.rejected': 'rejected',
    'draft.published': 'published',
    'draft.submitted': 'pending_approval',
    'draft.created': 'draft',
    'draft.expired': 'expired',
    'draft.archived': 'archived',
  };
  return map[action] || null;
}

function toIsoWeekAgo() {
  const date = new Date();
  date.setDate(date.getDate() - 7);
  return date.toISOString();
}

function getKnownChannels() {
  return ['buffer'];
}

function getCredentialState(provider) {
  if (!provider?.hasAccessToken) {
    return 'disconnected';
  }

  if (!provider?.expiresAt) {
    return 'connected';
  }

  const expiresAt = new Date(provider.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) {
    return 'connected';
  }

  const daysLeft = (expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
  if (daysLeft <= 7) {
    return 'expiring';
  }

  return 'connected';
}

router.get('/summary', async (req, res, next) => {
  try {
    const weekAgoIso = toIsoWeekAgo();

    // Recruiter (and viewer) see their OWN activity. Owner sees the whole team.
    // Design review: each user's dashboard should reflect their own work; the
    // 'Jouw' affordance in the frontend expects created_by-filtered counts here.
    const isPersonal = !['owner', 'manager'].includes(req.user.role);
    const personalFilter = (query) =>
      isPersonal ? query.eq('created_by', req.user.id) : query;

    const [
      pendingApprovalResult,
      publishedThisWeekResult,
      activeVacaturesResult,
      recentActivityResult,
      channelRowsResult,
      approvalQueueResult,
      feedStatusResult,
      teamPendingCountResult,
      teamPublishedCountResult,
      teamActiveVacaturesResult,
    ] = await Promise.all([
      personalFilter(
        supabase.from('drafts').select('*', { count: 'exact', head: true }).eq('status', 'pending_approval')
      ),
      personalFilter(
        supabase
          .from('drafts')
          .select('*', { count: 'exact', head: true })
          .eq('status', 'published')
          .gte('updated_at', weekAgoIso)
      ),
      personalFilter(
        supabase
          .from('drafts')
          .select('*', { count: 'exact', head: true })
          .eq('type', 'vacature')
          .eq('status', 'actief')
      ),
      (async () => {
        let q = supabase
          .from('activity_log')
          .select('id, user_id, user_name, action, resource_type, resource_id, metadata, created_at')
          .order('created_at', { ascending: false })
          .limit(10);
        if (isPersonal) {
          q = q.eq('user_id', req.user.id);
        }
        return q;
      })(),
      getAllCredentialStatuses().then((data) => ({ data, error: null })),
      // "Openstaande concepten" widget. Owner sees all pending_approval items
      // (the classic approval queue) PLUS their own drafts (Mathis is the sole
      // author, so pending_approval was always empty and the widget was dead).
      // Recruiter sees only their own drafts — nothing they'd approve, but
      // they need a "concepten die ik nog moet afmaken" surface.
      // Viewer sees nothing (falls through to []).
      ['owner', 'manager'].includes(req.user.role)
        ? supabase
            .from('drafts')
            .select('id, type, status, created_at, form_data, blog_titel, created_by, creator:users!drafts_created_by_fkey(name)')
            .or(`status.eq.pending_approval,and(status.eq.draft,created_by.eq.${req.user.id})`)
            .order('created_at', { ascending: true })
            .limit(10)
        : req.user.role === 'recruiter'
        ? supabase
            .from('drafts')
            .select('id, type, status, created_at, form_data, blog_titel, created_by, creator:users!drafts_created_by_fkey(name)')
            .eq('created_by', req.user.id)
            .eq('status', 'draft')
            .order('created_at', { ascending: true })
            .limit(10)
        : Promise.resolve({ data: [], error: null }),
      ['owner', 'manager'].includes(req.user.role)
        ? getJobsFeedStatus().then((data) => ({ data, error: null }))
        : Promise.resolve({ data: null, error: null }),
      // Owner/manager also gets team-wide totals rendered in the 'Team totaal' section.
      ['owner', 'manager'].includes(req.user.role)
        ? supabase.from('drafts').select('*', { count: 'exact', head: true }).eq('status', 'pending_approval')
        : Promise.resolve({ count: 0, error: null }),
      ['owner', 'manager'].includes(req.user.role)
        ? supabase
            .from('drafts')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'published')
            .gte('updated_at', weekAgoIso)
        : Promise.resolve({ count: 0, error: null }),
      ['owner', 'manager'].includes(req.user.role)
        ? supabase
            .from('drafts')
            .select('*', { count: 'exact', head: true })
            .eq('type', 'vacature')
            .eq('status', 'actief')
        : Promise.resolve({ count: 0, error: null }),
    ]);

    const errors = [
      pendingApprovalResult.error,
      publishedThisWeekResult.error,
      activeVacaturesResult.error,
      recentActivityResult.error,
      channelRowsResult.error,
      approvalQueueResult.error,
      feedStatusResult.error,
    ].filter(Boolean);

    if (errors.length > 0) {
      throw errors[0];
    }

    const channelMap = new Map();
    const channelRows = channelRowsResult.data || [];

    for (const row of channelRows) {
      channelMap.set(row.provider, {
        channel: row.provider,
        status: getCredentialState(row),
        updatedAt: row.updatedAt,
      });
    }

    for (const channel of getKnownChannels()) {
      if (!channelMap.has(channel)) {
        channelMap.set(channel, {
          channel,
          status: 'disconnected',
          updatedAt: null,
        });
      }
    }

    const recentActivity = (recentActivityResult.data || []).map((item) => ({
      id: item.id,
      title: formatActivityTitle(item),
      action: item.action,
      userName: item.user_name,
      metadata: item.metadata,
      status: actionToStatus(item.action),
      updatedAt: item.created_at,
    }));

    const approvalQueue = (approvalQueueResult.data || []).map((item) => ({
      id: item.id,
      type: item.type,
      createdAt: item.created_at,
      status: item.status,
      title: item.blog_titel || getDraftTitle(item.form_data),
      creatorName: item.creator?.name || 'Onbekend',
    }));

    // ---- Role-specific widgets ----
    const roleExtras = {};
    const userRole = req.user.role;

    if (userRole === 'recruiter' || (userRole === 'manager' && userRole !== 'owner')) {
      // My recent drafts
      const { data: myDrafts } = await supabase
        .from('drafts')
        .select('id, type, status, updated_at, form_data, blog_titel')
        .eq('created_by', req.user.id)
        .order('updated_at', { ascending: false })
        .limit(5);

      roleExtras.myRecentDrafts = (myDrafts || []).map((d) => ({
        id: d.id,
        type: d.type,
        title: d.blog_titel || getDraftTitle(d.form_data),
        status: d.status,
        updatedAt: d.updated_at,
      }));

      // Week summary from activity_log
      const { data: weekActions } = await supabase
        .from('activity_log')
        .select('action')
        .eq('user_id', req.user.id)
        .gte('created_at', weekAgoIso);

      const weekSummary = { submitted: 0, approved: 0, rejected: 0 };
      for (const row of weekActions || []) {
        if (row.action === 'draft.submitted') weekSummary.submitted++;
        else if (row.action === 'draft.approved') weekSummary.approved++;
        else if (row.action === 'draft.rejected') weekSummary.rejected++;
      }
      roleExtras.weekSummary = weekSummary;
    }

    if (userRole === 'owner' || userRole === 'manager') {
      // Team weekly overview from activity_log
      const { data: teamActions } = await supabase
        .from('activity_log')
        .select('user_name, action')
        .gte('created_at', weekAgoIso);

      const teamMap = new Map();
      for (const row of teamActions || []) {
        const name = row.user_name || 'Onbekend';
        if (!teamMap.has(name)) {
          teamMap.set(name, { name, submitted: 0, approved: 0, published: 0 });
        }
        const entry = teamMap.get(name);
        if (row.action === 'draft.submitted') entry.submitted++;
        else if (row.action === 'draft.approved') entry.approved++;
        else if (row.action === 'draft.published') entry.published++;
      }
      roleExtras.teamWeekly = Array.from(teamMap.values());
    }

    if (userRole === 'viewer') {
      // Recent publications for viewer
      const { data: pubDrafts } = await supabase
        .from('drafts')
        .select('id, type, status, updated_at, form_data, blog_titel')
        .in('status', ['published', 'actief'])
        .order('updated_at', { ascending: false })
        .limit(5);

      roleExtras.recentPublications = (pubDrafts || []).map((d) => ({
        id: d.id,
        type: d.type,
        title: d.blog_titel || getDraftTitle(d.form_data),
        status: d.status,
        updatedAt: d.updated_at,
      }));
    }

    // --- Monthly stats (#27) ---
    const nowDate = new Date();
    const currentMonthStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1);
    const prevMonthStart = new Date(nowDate.getFullYear(), nowDate.getMonth() - 1, 1);
    const prevMonthEnd = currentMonthStart;

    const { data: allDraftsForMonthly } = await supabase
      .from('drafts')
      .select('id, type, status, updated_at, created_at')
      .in('status', ['published', 'actief', 'draft', 'pending_approval', 'approved', 'rejected', 'expired', 'archived']);

    function countMonthlyStats(drafts, monthStart, monthEnd) {
      const result = { vacatures: 0, posts: 0, blogs: 0, totalGenerated: 0 };
      for (const d of drafts || []) {
        const updatedAt = new Date(d.updated_at || d.created_at);
        const createdAt = new Date(d.created_at);
        if (createdAt >= monthStart && createdAt < monthEnd) {
          result.totalGenerated++;
        }
        if (['published', 'actief'].includes(d.status) && updatedAt >= monthStart && updatedAt < monthEnd) {
          if (d.type === 'vacature') result.vacatures++;
          else if (d.type === 'marketing-post') result.posts++;
          else if (d.type === 'blog') result.blogs++;
        }
      }
      return result;
    }

    const currentMonthEnd = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 1);
    const currentStats = countMonthlyStats(allDraftsForMonthly, currentMonthStart, currentMonthEnd);
    const previousStats = countMonthlyStats(allDraftsForMonthly, prevMonthStart, prevMonthEnd);

    const monthLabel = nowDate.toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' });

    // --- Channel distribution (#27) ---
    const { data: channelPubsThisMonth } = await supabase
      .from('publications')
      .select('channel')
      .eq('status', 'success')
      .gte('published_at', currentMonthStart.toISOString());

    // Also count vacature-type drafts published this month (they go via XML feed)
    const xmlFeedCount = currentStats.vacatures;

    const channelCounts = {};
    for (const p of channelPubsThisMonth || []) {
      const ch = p.channel || 'unknown';
      channelCounts[ch] = (channelCounts[ch] || 0) + 1;
    }
    const channelDistribution = [
      { channel: 'xml-feed', label: 'XML Feed', count: xmlFeedCount },
      ...Object.entries(channelCounts).map(([channel, count]) => ({
        channel,
        label: { linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram' }[channel] || channel,
        count,
      })),
    ].filter((c) => c.count > 0);

    // --- Daily activity (30 days, #27) ---
    const thirtyDaysAgo = new Date(nowDate.getTime() - 30 * 24 * 60 * 60 * 1000);
    const { data: dailyActivityRows } = await supabase
      .from('activity_log')
      .select('created_at')
      .gte('created_at', thirtyDaysAgo.toISOString());

    const dailyMap = {};
    for (let i = 0; i < 30; i++) {
      const d = new Date(nowDate);
      d.setDate(d.getDate() - (29 - i));
      const key = d.toISOString().slice(0, 10);
      dailyMap[key] = 0;
    }
    for (const row of dailyActivityRows || []) {
      const key = new Date(row.created_at).toISOString().slice(0, 10);
      if (dailyMap[key] !== undefined) {
        dailyMap[key]++;
      }
    }
    const dailyActivity = Object.entries(dailyMap).map(([date, count]) => ({ date, count }));

    return res.json({
      // Monthly stats (#27)
      monthlyStats: {
        current: currentStats,
        previous: previousStats,
        monthLabel,
      },
      channelDistribution,
      dailyActivity,
      // Personal counts for the caller. Frontend renders these under 'Jouw'.
      counts: {
        pendingApproval: pendingApprovalResult.count || 0,
        publishedThisWeek: publishedThisWeekResult.count || 0,
        activeVacatures: activeVacaturesResult.count || 0,
      },
      // Team totals (owner only). Frontend renders these beneath 'Team totaal'.
      teamCounts: ['owner', 'manager'].includes(req.user.role)
        ? {
            pendingApproval: teamPendingCountResult.count || 0,
            publishedThisWeek: teamPublishedCountResult.count || 0,
            activeVacatures: teamActiveVacaturesResult.count || 0,
          }
        : null,
      viewScope: isPersonal ? 'personal' : 'team',
      approvalQueue,
      recentActivity,
      feedHealth: feedStatusResult.data,
      channelHealth: Array.from(channelMap.values())
        .map(({ channel, status, updatedAt }) => ({ channel, status, updatedAt }))
        .sort((a, b) => a.channel.localeCompare(b.channel)),
      ...roleExtras,
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/queue/:id/approve', requireRole(['owner', 'manager']), async (req, res, next) => {
  try {
    const { id } = req.params;

    // Fetch draft to determine type (vacatures → actief, others → approved)
    const { data: draft, error: fetchError } = await supabase
      .from('drafts')
      .select('id, type, status, created_by, form_data, sollicitatie_url, omschrijving_nl')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) throw fetchError;

    if (!draft || !['draft', 'pending_approval'].includes(draft.status)) {
      return res.status(404).json({ error: 'Concept niet gevonden of niet meer in wachtrij.' });
    }

    const validationError = validateVacatureForApproval(draft);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const nextStatus = draft.type === 'vacature' ? 'actief' : 'approved';

    const { error } = await supabase
      .from('drafts')
      .update({
        status: nextStatus,
        reviewed_by: req.user.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (error) throw error;

    logActivity(req.user.id, req.user.name, 'draft.approved', 'draft', id, { title: getDraftTitle(draft.form_data) });

    // For vacatures, approval = publication (appears in XML feed), so also log
    // draft.published so the dashboard "Gepubliceerd" counter is accurate.
    if (draft.type === 'vacature') {
      logActivity(req.user.id, req.user.name, 'draft.published', 'draft', id, { title: getDraftTitle(draft.form_data), channels: ['xml-feed'] });
    }

    if (draft.created_by && draft.created_by !== req.user.id) {
      notifyAfterCommit('draft.approved', {
        draft_id: id,
        actor_name: req.user.name || req.user.email || 'De eigenaar',
        title: getDraftTitle(draft.form_data) || 'concept',
        recipient_user_ids: [draft.created_by],
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    return next(error);
  }
});

router.post('/queue/:id/reject', requireRole(['owner', 'manager']), async (req, res, next) => {
  try {
    const { id } = req.params;
    const comment = String(req.body?.comment || '').trim();

    const { data: draft, error: fetchError } = await supabase
      .from('drafts')
      .select('id, status, created_by, form_data')
      .eq('id', id)
      .maybeSingle();

    if (fetchError) throw fetchError;

    if (!draft || !['draft', 'pending_approval'].includes(draft.status)) {
      return res.status(404).json({ error: 'Concept niet gevonden of niet meer in wachtrij.' });
    }

    const formData = { ...(draft.form_data || {}), review_comment: comment || null };

    const { error } = await supabase
      .from('drafts')
      .update({
        status: 'rejected',
        reviewed_by: req.user.id,
        form_data: formData,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (error) throw error;

    logActivity(req.user.id, req.user.name, 'draft.rejected', 'draft', id, { title: getDraftTitle(draft.form_data), reason: comment });

    if (draft.created_by && draft.created_by !== req.user.id) {
      notifyAfterCommit('draft.rejected', {
        draft_id: id,
        actor_name: req.user.name || req.user.email || 'De eigenaar',
        title: getDraftTitle(draft.form_data) || 'concept',
        reason: comment,
        recipient_user_ids: [draft.created_by],
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    return next(error);
  }
});

// GET /api/dashboard/analytics — chart data computed from drafts + publications
router.get('/analytics', async (_req, res, next) => {
  try {
    const now = new Date();
    const eightWeeksAgo = new Date(now.getTime() - 8 * 7 * 24 * 60 * 60 * 1000);

    // 1. Content per week (last 8 weeks): drafts created per week, grouped by type
    const { data: recentDrafts, error: e1 } = await supabase
      .from('drafts')
      .select('type, created_at')
      .gte('created_at', eightWeeksAgo.toISOString());
    if (e1) throw e1;

    // Build week buckets for last 8 weeks
    const weekLabels = [];
    for (let i = 7; i >= 0; i--) {
      const weekStart = new Date(now.getTime() - i * 7 * 24 * 60 * 60 * 1000);
      const day = weekStart.getDay();
      const diffToMonday = day === 0 ? 6 : day - 1;
      const monday = new Date(weekStart);
      monday.setDate(weekStart.getDate() - diffToMonday);
      monday.setHours(0, 0, 0, 0);
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      const fmt = (d) => `${d.getDate()} ${d.toLocaleString('nl-NL', { month: 'short' })}`;
      weekLabels.push({
        label: `${fmt(monday)} - ${fmt(sunday)}`,
        start: monday.getTime(),
        end: sunday.getTime() + 24 * 60 * 60 * 1000,
      });
    }

    const contentPerWeek = weekLabels.map((w) => {
      const bucket = { week: w.label, vacature: 0, marketing: 0 };
      for (const d of recentDrafts || []) {
        const t = new Date(d.created_at).getTime();
        if (t >= w.start && t < w.end) {
          if (d.type === 'vacature') bucket.vacature++;
          else bucket.marketing++;
        }
      }
      return bucket;
    });

    // 2. Publications by channel: count grouped by channel and status
    const { data: pubs, error: e2 } = await supabase
      .from('publications')
      .select('channel, status');
    if (e2) throw e2;

    const channelMap = {};
    for (const p of pubs || []) {
      const ch = p.channel || 'onbekend';
      if (!channelMap[ch]) channelMap[ch] = { channel: ch, success: 0, pending: 0, failed: 0 };
      if (p.status === 'success') channelMap[ch].success++;
      else if (p.status === 'failed') channelMap[ch].failed++;
      else channelMap[ch].pending++;
    }
    const publicationsByChannel = Object.values(channelMap);

    // 3. Status distribution: count of drafts grouped by status
    const { data: allDrafts, error: e3 } = await supabase
      .from('drafts')
      .select('status');
    if (e3) throw e3;

    const statusCounts = {};
    for (const d of allDrafts || []) {
      const s = d.status || 'draft';
      statusCounts[s] = (statusCounts[s] || 0) + 1;
    }
    const statusDistribution = Object.entries(statusCounts).map(([status, count]) => ({
      status,
      count,
    }));

    // 4. Active vacatures over time (last 8 weeks) — approximate via drafts
    //    with type=vacature and status=actief, bucketed by updated_at
    const { data: activeVacs, error: e4 } = await supabase
      .from('drafts')
      .select('updated_at')
      .eq('type', 'vacature')
      .eq('status', 'actief');
    if (e4) throw e4;

    // Current active count (used as baseline)
    const currentActive = (activeVacs || []).length;

    const activeVacaturesPerWeek = weekLabels.map((w, idx) => {
      // Simple approach: show current count for the last week,
      // and count how many were updated before each week's end
      if (idx === weekLabels.length - 1) {
        return { week: w.label, count: currentActive };
      }
      const count = (activeVacs || []).filter((v) => {
        const t = new Date(v.updated_at).getTime();
        return t < w.end;
      }).length;
      return { week: w.label, count };
    });

    return res.json({
      contentPerWeek,
      publicationsByChannel,
      statusDistribution,
      activeVacaturesPerWeek,
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
