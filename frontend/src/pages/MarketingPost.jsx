import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useAutosaveDraft, formatSavedAt } from '../hooks/useAutosaveDraft';
import useImagePath from '../hooks/useImagePath';
import useCriticus from '../hooks/useCriticus';
import { api, GENERATE_TIMEOUT_MS } from '../lib/api';
import ImageSection from '../components/shared/ImageSection';
import PlatformPreview from '../components/shared/PlatformPreview';
import GenerationProgress from '../components/shared/GenerationProgress';
import VersionHistoryPicker from '../components/shared/VersionHistoryPicker';
import StatusBadge from '../components/shared/StatusBadge';
import StatusStrip from '../components/shared/StatusStrip';
import StickyFooter from '../components/shared/StickyFooter';
import FormMessage from '../components/shared/FormMessage';
import ConfirmDialog from '../components/shared/ConfirmDialog';
import '../components/shared/status-strip.css';
import '../components/shared/toast.css';
import '../components/shared/draft-common.css';
import './marketing-post.css';

const CHANNEL_OPTIONS = [
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'instagram', label: 'Instagram' },
];

const PREVIEW_TABS = [
  { key: 'linkedin_post', label: 'LinkedIn' },
  { key: 'social_nl', label: 'Facebook' },
  { key: 'instagram_caption', label: 'Instagram' },
];

const DEFAULT_FORM = {
  onderwerp: '',
  type: 'Opdrachtgevers',
  kanalen: [],
  template: 'statement',
};

const TEMPLATE_OPTIONS = [
  { key: 'statement', label: 'Statement (tekst op merk)' },
  { key: 'photo-feature', label: 'Foto met tekst' },
];

export default function MarketingPost() {
  const { role, user, refreshSession } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const draftIdParam = searchParams.get('draftId');
  const [draftId, setDraftId] = useState(draftIdParam);
  const [formEdits, setFormEdits] = useState({});
  const [contentEdits, setContentEdits] = useState({});
  const [unsplashSuggestions, setUnsplashSuggestions] = useState([]);
  const [imageSearchTerms, setImageSearchTerms] = useState([]);
  const [activeTab, setActiveTab] = useState('linkedin_post');
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [steeringNotes, setSteeringNotes] = useState('');
  // Per-channel scheduling: { linkedin: '2026-09-19T09:00', instagram: '2026-09-19T13:00' }
  const [channelSchedule, setChannelSchedule] = useState({});

  const brandQuery = useQuery({
    queryKey: ['brand-settings'],
    queryFn: () => api('/brand'),
  });

  const existingDraftQuery = useQuery({
    queryKey: ['draft-detail-marketing', draftIdParam],
    queryFn: () => api(`/drafts/${draftIdParam}`),
    enabled: Boolean(draftIdParam),
  });

  const loadedDraft = existingDraftQuery.data?.draft;

  const form = useMemo(
    () => ({
      ...DEFAULT_FORM,
      ...(loadedDraft?.form_data || {}),
      ...formEdits,
      kanalen: Array.isArray(formEdits.kanalen)
        ? formEdits.kanalen
        : Array.isArray(loadedDraft?.form_data?.kanalen)
        ? loadedDraft.form_data.kanalen
        : DEFAULT_FORM.kanalen,
    }),
    [loadedDraft, formEdits]
  );

  const content = useMemo(
    () => ({
      linkedin_post: loadedDraft?.linkedin_post || '',
      social_nl: loadedDraft?.social_nl || '',
      instagram_caption: loadedDraft?.instagram_caption || '',
      ...contentEdits,
    }),
    [loadedDraft, contentEdits]
  );

  const [imagePath, setImagePathOverride] = useImagePath(loadedDraft);

  const autosave = useAutosaveDraft(draftId, form);

  const {
    passed: criticusPassed,
    notes: criticusNotes,
    setOverride: setCriticusOverride,
  } = useCriticus(loadedDraft);

  const effectiveDraftId = draftId || draftIdParam;

  // Poll for the background criticus result AND the rendered image. These finish
  // independently, so we keep polling until both have arrived (bounded), rather
  // than stopping as soon as criticus resolves — otherwise a slower image render
  // would never appear without a manual reload.
  const pollCountRef = useRef(0);
  useEffect(() => {
    const needsCriticus = criticusPassed === null;
    const needsImage = !imagePath;
    if ((!needsCriticus && !needsImage) || !effectiveDraftId || isGenerating) {
      pollCountRef.current = 0;
      return;
    }

    const interval = setInterval(() => {
      pollCountRef.current += 1;
      if (pollCountRef.current > 8) {
        clearInterval(interval);
        return;
      }
      // Guard: geen /drafts/null bij een race na createDraft.
      if (!draftIdParam) {
        return;
      }
      // Zelfde consolidatie als in VacaturePlaatsen: één refetch, geen
      // aparte api()/setState-flow. Structural sharing van TanStack Query
      // houdt loadedDraft-reference stabiel bij ongewijzigde data, wat de
      // autosave-feedback-loop breekt.
      existingDraftQuery.refetch();
    }, 2000);

    return () => clearInterval(interval);
    // draftIdParam in de deps: zie VacaturePlaatsen voor rationale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [criticusPassed, imagePath, effectiveDraftId, isGenerating, draftIdParam]);

  const apiStatus = brandQuery.data?.apiStatus || {};

  function isChannelEnabled(key) {
    if (key === 'facebook' || key === 'instagram') {
      return Boolean(apiStatus.facebook_instagram);
    }

    return Boolean(apiStatus[key]);
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      api(`/drafts/${effectiveDraftId}`, {
        method: 'PUT',
        body: JSON.stringify({
          linkedin_post: content.linkedin_post,
          social_nl: content.social_nl,
          instagram_caption: content.instagram_caption,
          image_path: imagePath || null,
          criticus_passed: criticusPassed,
          criticus_notes: criticusNotes,
        }),
      }),
  });

  const submitForApprovalMutation = useMutation({
    mutationFn: () => api(`/drafts/${effectiveDraftId}/submit`, { method: 'POST' }),
  });

  const publishMutation = useMutation({
    mutationFn: (schedulePerChannel) => {
      const hasSchedule = schedulePerChannel && Object.keys(schedulePerChannel).length > 0;
      return api(`/publish/${effectiveDraftId}`, {
        method: 'POST',
        body: JSON.stringify(hasSchedule ? { schedulePerChannel } : {}),
      });
    },
  });

  function updateField(key, value) {
    setFormEdits((prev) => ({ ...prev, [key]: value }));
  }

  function toggleChannel(channelKey) {
    setFormEdits((prev) => {
      const current = Array.isArray(prev.kanalen) ? prev.kanalen : form.kanalen;
      const exists = current.includes(channelKey);
      if (exists) {
        return { ...prev, kanalen: current.filter((item) => item !== channelKey) };
      }

      return { ...prev, kanalen: [...current, channelKey] };
    });
  }

  async function handleGenerate(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    setError('');
    setSuccess('');

    if (form.kanalen.length === 0) {
      setError('Kies minimaal een kanaal.');
      return;
    }

    setIsGenerating(true);

    // Fold optional steering into beschrijving so the existing prompt reads it.
    const steeringText = steeringNotes.trim();
    const generationForm = steeringText
      ? {
          ...form,
          beschrijving: [form.beschrijving, `Extra sturing van gebruiker: ${steeringText}`]
            .filter((chunk) => chunk && String(chunk).trim())
            .join('\n\n'),
        }
      : form;

    try {
      let targetDraftId = draftId;

      if (!targetDraftId) {
        const created = await api('/drafts', {
          method: 'POST',
          body: JSON.stringify({
            type: 'marketing-post',
            formData: generationForm,
          }),
        });

        targetDraftId = created?.draft?.id;
        setDraftId(targetDraftId);

        // URL syncen zodat existingDraftQuery (gekeyed op draftIdParam uit URL)
        // meteen de nieuwe id gebruikt. Zonder deze sync spam de poll de
        // backend met '/drafts/null' requests.
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.set('draftId', targetDraftId);
            return next;
          },
          { replace: true }
        );

        // If this was the caller's first draft, backend just set onboarded_at.
        // Refresh session so the dashboard checklist hides on the next visit.
        if (!user?.onboarded_at) {
          refreshSession();
        }
      }

      // Persist a pre-uploaded image before generating so the backend uses it
      // instead of rendering a Satori afbeelding.
      if (imagePath) {
        await api(`/drafts/${targetDraftId}`, {
          method: 'PUT',
          body: JSON.stringify({ image_path: imagePath, status: 'draft' }),
        });
      }

      // Detect channels that already have content so we only generate missing ones.
      // This prevents overwriting a finished LinkedIn post when adding Instagram.
      const channelContentMap = {
        linkedin: content.linkedin_post,
        facebook: content.social_nl,
        instagram: content.instagram_caption,
      };
      const hasAnyContent = Object.values(channelContentMap).some((v) => v && v.trim());
      const missingChannels = hasAnyContent
        ? form.kanalen.filter((k) => !channelContentMap[k]?.trim())
        : [];

      const generateBody = { formData: generationForm };
      if (missingChannels.length > 0 && missingChannels.length < form.kanalen.length) {
        // Partial generation: only generate for newly added channels
        generateBody.generateOnlyChannels = missingChannels;
      }

      const generated = await api(`/drafts/${targetDraftId}/generate`, {
        method: 'POST',
        timeoutMs: GENERATE_TIMEOUT_MS,
        body: JSON.stringify(generateBody),
      });

      setContentEdits({
        // For partial generation, keep existing edits for channels not regenerated
        linkedin_post: generated?.draft?.linkedin_post || content.linkedin_post || '',
        social_nl: generated?.draft?.social_nl || content.social_nl || '',
        instagram_caption: generated?.draft?.instagram_caption || content.instagram_caption || '',
      });
      if (generated?.draft?.image_path) {
        setImagePathOverride(generated.draft.image_path);
      } else {
        setImagePathOverride(undefined);
      }
      if (typeof generated?.draft?.criticus_passed === 'boolean') {
        setCriticusOverride({
          passed: generated.draft.criticus_passed,
          notes: generated.draft.criticus_notes || '',
        });
      } else {
        setCriticusOverride({ passed: undefined, notes: undefined });
      }
      const channelToTab = { linkedin: 'linkedin_post', facebook: 'social_nl', instagram: 'instagram_caption' };
      // Switch to the first newly generated channel so the user sees the new content
      const tabSource = generateBody.generateOnlyChannels || form.kanalen;
      const firstTab = tabSource.map((k) => channelToTab[k]).find(Boolean) || 'linkedin_post';
      setActiveTab(firstTab);
      setUnsplashSuggestions(generated?.unsplash_suggestions || []);
      setImageSearchTerms(generated?.image_search_terms || []);
      if (generateBody.generateOnlyChannels) {
        const channelNames = generateBody.generateOnlyChannels.join(', ');
        setSuccess(`Content voor ${channelNames} bijgegenereerd. Bestaande tekst is behouden.`);
      } else {
        setSuccess('Marketingconcept succesvol gegenereerd.');
      }
      setSteeringNotes('');
    } catch (err) {
      setError(err.message || 'Genereren is mislukt.');
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleSaveDraft() {
    setError('');
    setSuccess('');

    try {
      await saveMutation.mutateAsync();
      setSuccess('Concept opgeslagen.');
    } catch (err) {
      setError(err.message || 'Opslaan is mislukt.');
    }
  }

  async function handleSubmitForApproval() {
    setError('');
    setSuccess('');

    try {
      await saveMutation.mutateAsync();
      await submitForApprovalMutation.mutateAsync();
      setSuccess('Concept ingediend ter goedkeuring.');
    } catch (err) {
      setError(err.message || 'Indienen is mislukt.');
    }
  }

  // Builds a { channel: ISO } map from the per-channel datetime-local values.
  function resolveScheduleMap() {
    const map = {};
    for (const [ch, val] of Object.entries(channelSchedule)) {
      if (!val) continue;
      const parsed = new Date(val);
      if (!Number.isNaN(parsed.getTime())) {
        map[ch] = parsed.toISOString();
      }
    }
    return Object.keys(map).length > 0 ? map : null;
  }

  const hasAnySchedule = Object.values(channelSchedule).some(Boolean);

  async function handleApproveAndPublish() {
    setError('');
    setSuccess('');
    const scheduleMap = resolveScheduleMap();

    try {
      await saveMutation.mutateAsync();
      await api(`/drafts/${effectiveDraftId}/approve`, { method: 'POST' });
    } catch (err) {
      setError(err.message || 'Goedkeuren is mislukt.');
      return;
    }

    try {
      await publishMutation.mutateAsync(scheduleMap);
      setSuccess(
        scheduleMap
          ? 'Marketingpost is goedgekeurd en ingepland via Buffer.'
          : 'Marketingpost is goedgekeurd en gepubliceerd op gekoppelde kanalen.'
      );
      setChannelSchedule({});
    } catch (err) {
      setError(
        `Goedgekeurd, maar publiceren is mislukt: ${err.message || 'Onbekende fout.'} Controleer de kanaalinstellingen in Merk instellingen en probeer opnieuw.`
      );
    }
  }

  async function handleRetryPublish() {
    setError('');
    setSuccess('');
    const scheduleMap = resolveScheduleMap();

    try {
      // Save current edits first
      await saveMutation.mutateAsync();
    } catch (err) {
      setError(err.message || 'Opslaan mislukt.');
      return;
    }

    try {
      // Try reschedule-content first (cancels existing scheduled posts + re-creates)
      const hasSchedule = scheduleMap && Object.keys(scheduleMap).length > 0;
      const result = await api(`/publish/${effectiveDraftId}/reschedule-content`, {
        method: 'POST',
        body: JSON.stringify(hasSchedule ? { schedulePerChannel: scheduleMap } : {}),
      });
      setSuccess(
        `Ingeplande posts bijgewerkt: ${result.cancelledCount || 0} geannuleerd, ${result.scheduledCount || 0} opnieuw ingepland.`
      );
      setChannelSchedule({});
    } catch (rescheduleErr) {
      // 409 = no scheduled publications found — fall back to normal publish
      if (rescheduleErr?.status === 409) {
        try {
          await publishMutation.mutateAsync(scheduleMap);
          setSuccess(
            scheduleMap
              ? 'Ingepland via Buffer.'
              : 'Marketingpost is succesvol gepubliceerd.'
          );
          setChannelSchedule({});
        } catch (err) {
          setError(`Publiceren mislukt: ${err.message || 'Controleer kanaalinstellingen.'}`);
        }
      } else {
        setError(`Herplannen mislukt: ${rescheduleErr.message || 'Controleer kanaalinstellingen.'}`);
      }
    }
  }

  const deleteMutation = useMutation({
    mutationFn: () => api(`/drafts/${draftId}`, { method: 'DELETE' }),
    onSuccess: () => navigate('/content-wachtrij'),
    onError: (err) => setError(err.message || 'Verwijderen mislukt.'),
  });

  const isBusy =
    isGenerating ||
    saveMutation.isPending ||
    submitForApprovalMutation.isPending ||
    publishMutation.isPending ||
    deleteMutation.isPending;

  if (existingDraftQuery.isLoading) {
    return <p>Concept wordt geladen...</p>;
  }

  if (role === 'viewer') {
    return (
      <div className="marketing-layout">
        <div className="viewer-readonly-banner">
          Je hebt leesrechten. Je kunt geen marketingposts aanmaken of bewerken.
        </div>
      </div>
    );
  }

  const autosaveLabel = autosave.isSaving
    ? 'Opslaan...'
    : autosave.error
    ? autosave.error
    : formatSavedAt(autosave.savedAt);

  return (
    <div className="marketing-layout">
      <form className="marketing-form" onSubmit={handleGenerate}>
        {draftId && autosaveLabel ? (
          <div className={`autosave-indicator${autosave.error ? ' error' : ''}`}>
            {autosaveLabel}
          </div>
        ) : null}
        <label className="marketing-field">
          Onderwerp
          <input
            value={form.onderwerp}
            onChange={(event) => updateField('onderwerp', event.target.value)}
            required
          />
        </label>

        <label className="marketing-field">
          Aanvullende context (optioneel)
          <textarea
            value={form.beschrijving || ''}
            onChange={(event) => updateField('beschrijving', event.target.value)}
            rows={3}
            placeholder="Extra context voor de AI, bijv. aanleiding, specifieke boodschap of doelgroep..."
          />
        </label>

        <div className="marketing-field">
          <span>Type</span>
          <div className="marketing-radio-group">
            {['Opdrachtgevers', 'Kandidaten'].map((value) => {
              const checked = form.type === value;
              return (
                <label
                  key={value}
                  className={`marketing-radio-item${checked ? ' checked' : ''}`}
                >
                  <input
                    type="radio"
                    name="marketing-type"
                    checked={checked}
                    onChange={() => updateField('type', value)}
                  />
                  {value}
                </label>
              );
            })}
          </div>
        </div>

        <div className="marketing-field">
          <span>Visualisatie</span>
          <div className="marketing-radio-group">
            {TEMPLATE_OPTIONS.map((option) => {
              const checked = (form.template || 'statement') === option.key;
              return (
                <label
                  key={option.key}
                  className={`marketing-radio-item${checked ? ' checked' : ''}`}
                >
                  <input
                    type="radio"
                    name="marketing-template"
                    checked={checked}
                    onChange={() => updateField('template', option.key)}
                  />
                  {option.label}
                </label>
              );
            })}
          </div>
        </div>

        <div className="marketing-field">
          <span>Kanalen</span>
          <div className="marketing-channel-group">
            {CHANNEL_OPTIONS.map((channel) => {
              const disabled = !isChannelEnabled(channel.key);
              const checked = form.kanalen.includes(channel.key);

              return (
                <label
                  key={channel.key}
                  className={`marketing-channel-item${disabled ? ' disabled' : ''}${checked ? ' checked' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleChannel(channel.key)}
                    disabled={disabled}
                  />
                  {channel.label}
                </label>
              );
            })}
          </div>
        </div>

        <ImageSection
          imagePath={imagePath}
          onSelect={(path) => setImagePathOverride(path)}
          suggestions={unsplashSuggestions}
          searchTerms={imageSearchTerms}
          disabled={isBusy}
        />

        <div className="marketing-actions">
          <button type="submit" disabled={isBusy || brandQuery.isLoading}>
            Concept genereren
          </button>
        </div>
      </form>

      <GenerationProgress active={isGenerating} />


      {effectiveDraftId && !isGenerating ? (
        <section className="marketing-preview">
          <div className="marketing-preview-header">
            <h3>Voorbeeld en bewerken</h3>
            <StatusBadge status={loadedDraft?.status || 'draft'} />
          </div>

          <StatusStrip
            rows={[
              {
                key: 'criticus',
                label: 'Criticus',
                state:
                  criticusPassed === null
                    ? 'pending'
                    : criticusPassed
                    ? 'ready'
                    : 'failed',
                detail:
                  criticusPassed === null
                    ? undefined
                    : criticusPassed
                    ? 'akkoord'
                    : criticusNotes || 'aandacht nodig',
              },
              {
                key: 'image',
                label: 'Afbeelding',
                state: imagePath ? 'ready' : 'pending',
              },
            ]}
          />

          {criticusPassed === false && criticusNotes ? (
            <details className="marketing-criticus fail" open>
              <summary>Criticus-notities</summary>
              <p>{criticusNotes}</p>
            </details>
          ) : null}

          <div className="marketing-regenerate">
            <label className="marketing-field">
              Niet helemaal wat je zoekt? Vertel de AI wat je anders wilt.
              <textarea
                value={steeringNotes}
                onChange={(event) => setSteeringNotes(event.target.value)}
                rows={2}
                placeholder="Bijv. Meer nadruk op flexibiliteit, korter, minder formeel..."
                disabled={isBusy}
              />
            </label>
            <button
              type="button"
              onClick={() => handleGenerate()}
              disabled={isBusy}
            >
              Opnieuw genereren
            </button>
          </div>

          <VersionHistoryPicker
            draftId={effectiveDraftId}
            history={loadedDraft?.generation_history || []}
            draftType="marketing-post"
            onRestored={(restored) => {
              if (!restored) return;
              setContentEdits({
                linkedin_post: restored.linkedin_post || '',
                social_nl: restored.social_nl || '',
                instagram_caption: restored.instagram_caption || '',
              });
              existingDraftQuery.refetch();
            }}
          />

          <div className="marketing-tabs">
            {PREVIEW_TABS.filter((tab) => {
              if (tab.key === 'linkedin_post') return form.kanalen.includes('linkedin');
              if (tab.key === 'social_nl') return form.kanalen.includes('facebook');
              if (tab.key === 'instagram_caption') return form.kanalen.includes('instagram');
              return true;
            }).map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={activeTab === tab.key ? 'active' : ''}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <textarea
            value={content[activeTab] || ''}
            onChange={(event) =>
              setContentEdits((prev) => ({
                ...prev,
                [activeTab]: event.target.value,
              }))
            }
          />

          <PlatformPreview
            platform={
              activeTab === 'linkedin_post'
                ? 'linkedin'
                : activeTab === 'social_nl'
                ? 'facebook'
                : activeTab === 'instagram_caption'
                ? 'instagram'
                : null
            }
            text={content[activeTab] || ''}
            imagePath={imagePath}
            brandName={brandQuery.data?.settings?.company_name || 'Light Personeelsdiensten'}
          />

          <button
            type="button"
            className="copy-text-btn"
            onClick={() => {
              navigator.clipboard.writeText(content[activeTab] || '');
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? 'Gekopieerd!' : 'Kopieer tekst'}
          </button>

          {(role === 'owner' || role === 'manager') ? (
            <ChannelScheduleBlock
              kanalen={form.kanalen}
              channelSchedule={channelSchedule}
              setChannelSchedule={setChannelSchedule}
              isBusy={isBusy}
            />
          ) : null}

          <StickyFooter
            autosaveLabel={autosave.isSaving ? 'Opslaan...' : formatSavedAt(autosave.savedAt)}
            autosaveError={autosave.error}
            onManualSave={autosave.forceSave}
          >
            <button type="button" onClick={handleSaveDraft} disabled={isBusy}>
              {['actief', 'approved', 'published'].includes(loadedDraft?.status) ? 'Wijzigingen opslaan' : 'Opslaan als concept'}
            </button>

            {role === 'recruiter' ? (
              <button type="button" onClick={handleSubmitForApproval} disabled={isBusy}>
                Indienen ter goedkeuring
              </button>
            ) : null}

            {(role === 'owner' || role === 'manager') && loadedDraft?.status === 'approved' ? (
              <button type="button" onClick={handleRetryPublish} disabled={isBusy}>
                {hasAnySchedule ? 'Inplannen via Buffer' : 'Opnieuw publiceren'}
              </button>
            ) : null}

            {(role === 'owner' || role === 'manager') && ['draft', 'pending_approval', 'rejected'].includes(loadedDraft?.status) ? (
              <button type="button" onClick={handleApproveAndPublish} disabled={isBusy}>
                {hasAnySchedule ? 'Goedkeuren en inplannen' : 'Goedkeuren en publiceren'}
              </button>
            ) : null}

            {draftId && (
              <button type="button" className="btn-destructive" onClick={() => setConfirmDelete(true)} disabled={isBusy}>
                Verwijderen
              </button>
            )}
          </StickyFooter>
        </section>
      ) : null}

      {error ? <FormMessage variant="error">{error}</FormMessage> : null}
      {success ? <FormMessage variant="success">{success}</FormMessage> : null}

      {confirmDelete && (
        <ConfirmDialog
          title="Concept verwijderen"
          message="Dit concept wordt permanent verwijderd. Dit kan niet ongedaan gemaakt worden."
          confirmLabel="Verwijderen"
          variant="destructive"
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}

const CHANNEL_LABELS = { linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram' };
const TIME_PRESETS = [
  { label: 'Ochtend', time: '09:00' },
  { label: 'Middag', time: '13:00' },
  { label: 'Avond', time: '18:00' },
];

function ChannelScheduleBlock({ kanalen, channelSchedule, setChannelSchedule, isBusy }) {
  const channels = Array.isArray(kanalen) ? kanalen : [];

  if (channels.length === 0) return null;

  function setChannelTime(channel, value) {
    setChannelSchedule((prev) => ({ ...prev, [channel]: value }));
  }

  function applyPreset(channel, time) {
    // Use tomorrow's date with the preset time
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dateStr = tomorrow.toISOString().slice(0, 10);
    setChannelTime(channel, `${dateStr}T${time}`);
  }

  return (
    <div className="marketing-schedule">
      <h4 className="schedule-title">Publicatiemoment per kanaal</h4>
      <p className="marketing-muted">Leeg = direct in Buffer-wachtrij.</p>
      <div className="schedule-channels">
        {channels.map((ch) => (
          <div key={ch} className="schedule-channel-row">
            <span className="schedule-channel-label">{CHANNEL_LABELS[ch] || ch}</span>
            <div className="schedule-channel-controls">
              <div className="schedule-presets">
                {TIME_PRESETS.map((preset) => (
                  <button
                    key={preset.time}
                    type="button"
                    className="schedule-preset-btn"
                    onClick={() => applyPreset(ch, preset.time)}
                    disabled={isBusy}
                    title={`Morgen ${preset.time}`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <input
                type="datetime-local"
                className="schedule-datetime"
                value={channelSchedule[ch] || ''}
                onChange={(e) => setChannelTime(ch, e.target.value)}
                disabled={isBusy}
              />
              {channelSchedule[ch] ? (
                <button
                  type="button"
                  className="schedule-clear-btn"
                  onClick={() => setChannelTime(ch, '')}
                  disabled={isBusy}
                  title="Wissen"
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
