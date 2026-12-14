import { useMemo, useRef, useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useAutosaveDraft, formatSavedAt } from '../hooks/useAutosaveDraft';
import useImagePath from '../hooks/useImagePath';
import useCriticus from '../hooks/useCriticus';
import { api, GENERATE_TIMEOUT_MS } from '../lib/api';
import GenerationProgress from '../components/shared/GenerationProgress';
import StatusStrip from '../components/shared/StatusStrip';
import StickyFooter from '../components/shared/StickyFooter';
import FormMessage from '../components/shared/FormMessage';
import ConfirmDialog from '../components/shared/ConfirmDialog';
import '../components/shared/status-strip.css';
import RichTextEditor from '../components/shared/RichTextEditor';
import ImageSection from '../components/shared/ImageSection';
import '../components/shared/toast.css';
import './blog-aanmaken.css';

const BLOG_CATEGORIES = [
  'Uitzendwerk',
  'Bedrijfsnieuws',
  'Werkzoekenden',
  'Opdrachtgevers',
  'Wet- en regelgeving',
];

// Blog translations auto-trigger on publish for all these languages.
const BLOG_TRANSLATION_LANGS = [
  { code: 'pl', label: 'Pools', native: 'Polski' },
  { code: 'bg', label: 'Bulgaars', native: 'Български' },
  { code: 'sk', label: 'Slowaaks', native: 'Slovenčina' },
  { code: 'lv', label: 'Lets', native: 'Latviešu' },
  { code: 'en', label: 'Engels', native: 'English' },
  { code: 'hu', label: 'Hongaars', native: 'Magyar' },
  { code: 'ro', label: 'Roemeens', native: 'Română' },
  { code: 'uk', label: 'Oekraïens', native: 'Українська' },
  { code: 'de', label: 'Duits', native: 'Deutsch' },
  { code: 'es', label: 'Spaans', native: 'Español' },
  { code: 'ru', label: 'Russisch', native: 'Русский' },
];

const DEFAULT_FORM = {
  onderwerp: '',
  categorie: 'Uitzendwerk',
  toon: '',
  bronnen: '',
};

export default function BlogAanmaken() {
  const { role, user, refreshSession } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const draftIdParam = searchParams.get('draftId');
  const [draftId, setDraftId] = useState(draftIdParam);
  const [formEdits, setFormEdits] = useState({});
  const [contentEdits, setContentEdits] = useState({});
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [unsplashSuggestions, setUnsplashSuggestions] = useState([]);
  const [imageSearchTerms, setImageSearchTerms] = useState([]);

  const existingDraftQuery = useQuery({
    queryKey: ['draft-detail-blog', draftIdParam],
    queryFn: () => api(`/drafts/${draftIdParam}`),
    enabled: Boolean(draftIdParam),
  });

  const loadedDraft = existingDraftQuery.data?.draft;

  const form = useMemo(
    () => ({
      ...DEFAULT_FORM,
      ...(loadedDraft?.form_data || {}),
      ...formEdits,
    }),
    [loadedDraft, formEdits]
  );

  const content = useMemo(
    () => ({
      blog_titel: loadedDraft?.blog_titel || '',
      blog_html: loadedDraft?.blog_html || '',
      teaser: loadedDraft?.form_data?.teaser || '',
      lead: loadedDraft?.form_data?.lead || '',
      ...contentEdits,
    }),
    [loadedDraft, contentEdits]
  );

  const [imagePath, setImagePathOverride] = useImagePath(loadedDraft);
  // Alleen de velden die de gebruiker in het formulier invult. De rest van
  // form_data (lead, teaser, slug, ...) kan hier verouderd zijn en zou bij een
  // autosave de nieuwere waarden in de database terugdraaien.
  const formInputs = {
    onderwerp: form.onderwerp,
    categorie: form.categorie,
    toon: form.toon,
    bronnen: form.bronnen,
  };
  const autosave = useAutosaveDraft(draftId, formInputs);
  const {
    passed: criticusPassed,
    notes: criticusNotes,
    setOverride: setCriticusOverride,
  } = useCriticus(loadedDraft);

  const effectiveDraftId = draftId || draftIdParam;

  // Determine which blog translations are still missing (only relevant after publish).
  const isPublished = loadedDraft?.status === 'published';
  const missingBlogTranslations = isPublished
    ? BLOG_TRANSLATION_LANGS.filter((lang) => {
        const entry = loadedDraft?.translations?.[lang.code];
        return !entry || !(entry.blog_titel || entry.blog_html);
      }).map((l) => l.code)
    : [];

  const completedBlogTranslations = isPublished
    ? BLOG_TRANSLATION_LANGS.filter((lang) => {
        const entry = loadedDraft?.translations?.[lang.code];
        return entry && (entry.blog_titel || entry.blog_html);
      }).map((l) => l.code)
    : [];

  // Poll for background criticus + image + blog translations
  const pollCountRef = useRef(0);
  useEffect(() => {
    const needsCriticus = criticusPassed === null;
    const needsImage = !imagePath;
    const needsTranslations = missingBlogTranslations.length > 0;
    if ((!needsCriticus && !needsImage && !needsTranslations) || !effectiveDraftId || isGenerating) {
      pollCountRef.current = 0;
      return;
    }
    const interval = setInterval(() => {
      pollCountRef.current += 1;
      // Cap at ~5 minutes for translations (100 * 3s).
      if (pollCountRef.current > 100) { clearInterval(interval); return; }
      if (!draftIdParam) return;
      existingDraftQuery.refetch();
    }, 3000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [criticusPassed, imagePath, effectiveDraftId, isGenerating, draftIdParam, missingBlogTranslations.length]);

  function refreshBlogTranslationsNow() {
    pollCountRef.current = 0;
    existingDraftQuery.refetch();
  }

  const saveMutation = useMutation({
    mutationFn: () =>
      api(`/drafts/${effectiveDraftId}`, {
        method: 'PUT',
        body: JSON.stringify({
          blog_titel: content.blog_titel,
          blog_html: content.blog_html,
          form_data: {
            ...formInputs,
            teaser: content.teaser,
            lead: content.lead,
          },
          image_path: imagePath || null,
          criticus_passed: criticusPassed,
          criticus_notes: criticusNotes,
        }),
      }),
    // Cache bijwerken, anders toont snel heropenen nog de oude versie.
    onSuccess: (saved) => {
      queryClient.setQueryData(['draft-detail-blog', effectiveDraftId], (old) =>
        old?.draft ? { ...old, draft: { ...old.draft, ...saved?.draft } } : old
      );
    },
  });

  const submitForApprovalMutation = useMutation({
    mutationFn: () => api(`/drafts/${effectiveDraftId}/submit`, { method: 'POST' }),
  });

  const publishMutation = useMutation({
    mutationFn: () =>
      api(`/publish/${effectiveDraftId}`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
  });

  function updateField(key, value) {
    setFormEdits((prev) => ({ ...prev, [key]: value }));
  }

  async function handleGenerate(event) {
    if (event?.preventDefault) event.preventDefault();
    setError('');
    setSuccess('');

    if (!form.onderwerp.trim()) {
      setError('Vul een onderwerp in.');
      return;
    }

    setIsGenerating(true);

    try {
      let targetDraftId = draftId;

      if (!targetDraftId) {
        const created = await api('/drafts', {
          method: 'POST',
          body: JSON.stringify({ type: 'blog', formData: form }),
        });
        targetDraftId = created?.draft?.id;
        setDraftId(targetDraftId);
        setSearchParams(
          (prev) => { const next = new URLSearchParams(prev); next.set('draftId', targetDraftId); return next; },
          { replace: true }
        );
        if (!user?.onboarded_at) refreshSession();
      }

      const generated = await api(`/drafts/${targetDraftId}/generate`, {
        method: 'POST',
        timeoutMs: GENERATE_TIMEOUT_MS,
        body: JSON.stringify({ formData: form }),
      });

      setContentEdits({
        blog_titel: generated?.draft?.blog_titel || '',
        blog_html: generated?.draft?.blog_html || '',
        teaser: generated?.draft?.form_data?.teaser || '',
        lead: generated?.draft?.form_data?.lead || '',
      });
      // Only override with actual values; leave undefined so polling picks up
      // background results (criticus + image render run async after generate).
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
      setUnsplashSuggestions(generated?.unsplash_suggestions || []);
      setImageSearchTerms(generated?.image_search_terms || []);
      setSuccess('Blogartikel succesvol gegenereerd.');
    } catch (err) {
      setError(err.message || 'Genereren is mislukt.');
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleSaveDraft() {
    setError(''); setSuccess('');
    try {
      await saveMutation.mutateAsync();
      setSuccess('Concept opgeslagen.');
    } catch (err) {
      setError(err.message || 'Opslaan is mislukt.');
    }
  }

  async function handleSubmitForApproval() {
    setError(''); setSuccess('');
    try {
      await saveMutation.mutateAsync();
      await submitForApprovalMutation.mutateAsync();
      setSuccess('Blogartikel ingediend ter goedkeuring.');
    } catch (err) {
      setError(err.message || 'Indienen is mislukt.');
    }
  }

  async function handleApproveAndPublish() {
    setError(''); setSuccess('');
    try {
      await saveMutation.mutateAsync();
      await api(`/drafts/${effectiveDraftId}/approve`, { method: 'POST' });
    } catch (err) {
      setError(err.message || 'Goedkeuren is mislukt.');
      return;
    }
    try {
      await publishMutation.mutateAsync();
      setSuccess('Blogartikel is goedgekeurd en gepubliceerd op de website.');
    } catch (err) {
      setError(`Goedgekeurd, maar publiceren is mislukt: ${err.message || 'Onbekende fout.'}`);
    }
  }

  const deleteMutation = useMutation({
    mutationFn: () => api(`/drafts/${draftId}`, { method: 'DELETE' }),
    onSuccess: () => navigate('/content-wachtrij'),
    onError: (err) => setError(err.message || 'Verwijderen mislukt.'),
  });

  const isBusy =
    isGenerating || saveMutation.isPending || submitForApprovalMutation.isPending || publishMutation.isPending || deleteMutation.isPending;

  if (existingDraftQuery.isLoading) return <p>Concept wordt geladen...</p>;

  if (role === 'viewer') {
    return (
      <div className="blog-layout">
        <div className="viewer-readonly-banner">
          Je hebt leesrechten. Je kunt geen blogartikelen aanmaken of bewerken.
        </div>
      </div>
    );
  }

  const autosaveLabel = autosave.isSaving
    ? 'Opslaan...'
    : autosave.error
    ? autosave.error
    : formatSavedAt(autosave.savedAt);

  const hasContent = content.blog_titel || content.blog_html;
  const draftStatus = loadedDraft?.status || 'draft';

  return (
    <div className="blog-layout">
      {loadedDraft && <StatusStrip status={draftStatus} type="blog" />}

      {loadedDraft?.status === 'published' && (
        <div className="criticus-result pass">
          <strong>Je bewerkt een gepubliceerd blogartikel.</strong> Wijzigingen worden opgeslagen zonder de status te wijzigen.
        </div>
      )}

      {isPublished && (
        <div className="blog-translations-status">
          <h3 className="blog-translations-heading">
            Website-vertalingen
            <span className="blog-translations-count">
              {completedBlogTranslations.length}/{BLOG_TRANSLATION_LANGS.length} klaar
            </span>
          </h3>
          <div className="blog-translations-grid">
            {BLOG_TRANSLATION_LANGS.map((lang) => {
              const done = completedBlogTranslations.includes(lang.code);
              return (
                <span
                  key={lang.code}
                  className={`blog-translation-chip ${done ? 'done' : 'pending'}`}
                  title={done ? `${lang.label} vertaling klaar` : `${lang.label} vertaling wordt gegenereerd...`}
                >
                  {done ? '✓' : '…'} {lang.native}
                </span>
              );
            })}
          </div>
          {missingBlogTranslations.length > 0 && (
            <button
              type="button"
              className="blog-translations-refresh"
              onClick={refreshBlogTranslationsNow}
            >
              ↻ Ververs vertalingen
            </button>
          )}
        </div>
      )}

      <form className="blog-form" onSubmit={handleGenerate}>
        {draftId && autosaveLabel ? (
          <div className={`autosave-indicator${autosave.error ? ' error' : ''}`}>
            {autosaveLabel}
          </div>
        ) : null}

        <label className="blog-field">
          Onderwerp
          <textarea
            value={form.onderwerp}
            onChange={(e) => updateField('onderwerp', e.target.value)}
            placeholder="Bijv. Hoe werkt uitzenden in de logistiek?"
            rows={3}
            required
          />
        </label>

        <label className="blog-field">
          Categorie
          <select value={form.categorie} onChange={(e) => updateField('categorie', e.target.value)}>
            {BLOG_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
        </label>

        <label className="blog-field">
          Toon (optioneel)
          <input
            value={form.toon}
            onChange={(e) => updateField('toon', e.target.value)}
            placeholder="Bijv. informeel, gericht op starters"
          />
        </label>

        <label className="blog-field">
          Bronnen &amp; extra input (optioneel)
          <textarea
            value={form.bronnen}
            onChange={(e) => updateField('bronnen', e.target.value)}
            placeholder={"Plak hier links naar artikelen, columns of andere bronnen.\nJe kunt ook extra context, cijfers of punten toevoegen die in de blog moeten komen."}
            rows={4}
          />
          <span className="field-hint">Links worden automatisch opgehaald en als inspiratie gebruikt.</span>
        </label>

        <FormMessage error={error} success={success} />

        <button type="submit" className="btn-primary" disabled={isBusy}>
          {isGenerating ? 'Bezig met genereren...' : draftId ? 'Opnieuw genereren' : 'Genereer blogartikel'}
        </button>
      </form>

      {isGenerating && <GenerationProgress label="Blogartikel wordt gegenereerd..." />}

      {hasContent && !isGenerating && (
        <div className="blog-preview">
          <h2 className="blog-preview-heading">Preview</h2>

          {criticusPassed !== null && (
            <div className={`criticus-result ${criticusPassed ? 'pass' : 'fail'}`}>
              <strong>Criticus:</strong>{' '}
              {criticusPassed ? 'Goedgekeurd' : 'Afgekeurd'}
              {criticusNotes ? ` — ${criticusNotes}` : ''}
            </div>
          )}

          <label className="blog-field">
            Titel
            <input
              value={content.blog_titel}
              onChange={(e) => setContentEdits((prev) => ({ ...prev, blog_titel: e.target.value }))}
            />
          </label>

          <label className="blog-field">
            Lead (openingszin)
            <textarea
              value={content.lead}
              onChange={(e) => setContentEdits((prev) => ({ ...prev, lead: e.target.value }))}
              rows={2}
            />
          </label>

          <label className="blog-field">
            Teaser (voor overzichtspagina)
            <textarea
              value={content.teaser}
              onChange={(e) => setContentEdits((prev) => ({ ...prev, teaser: e.target.value }))}
              rows={2}
              maxLength={220}
            />
            <span className="char-count">{content.teaser.length}/220</span>
          </label>

          <div className="blog-field">
            <label>Inhoud</label>
            <RichTextEditor
              value={content.blog_html}
              onChange={(html) => setContentEdits((prev) => ({ ...prev, blog_html: html }))}
            />
          </div>

          <ImageSection
            imagePath={imagePath}
            onSelect={(path) => setImagePathOverride(path)}
            suggestions={unsplashSuggestions}
            searchTerms={imageSearchTerms}
            disabled={isBusy}
          />

          <StickyFooter
            autosaveLabel={autosave.isSaving ? 'Opslaan...' : formatSavedAt(autosave.savedAt)}
            autosaveError={autosave.error}
            onManualSave={autosave.forceSave}
          >
            <button type="button" className="btn-secondary" onClick={handleSaveDraft} disabled={isBusy}>
              {['actief', 'approved', 'published'].includes(draftStatus) ? 'Wijzigingen opslaan' : 'Opslaan als concept'}
            </button>
            {role !== 'owner' && role !== 'manager' && (
              <button type="button" className="btn-primary" onClick={handleSubmitForApproval} disabled={isBusy}>
                Indienen ter goedkeuring
              </button>
            )}
            {(role === 'owner' || role === 'manager') && ['draft', 'pending_approval', 'rejected'].includes(draftStatus) && (
              <button type="button" className="btn-primary" onClick={handleApproveAndPublish} disabled={isBusy}>
                Goedkeuren en publiceren
              </button>
            )}

            {draftId && (
              <button type="button" className="btn-destructive" onClick={() => setConfirmDelete(true)} disabled={isBusy}>
                Verwijderen
              </button>
            )}
          </StickyFooter>
        </div>
      )}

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
