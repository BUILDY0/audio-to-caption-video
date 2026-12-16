import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { VideoPreview } from './VideoPreview';
import { SettingsPanel } from './SettingsPanel';
import { CaptionEditor } from './CaptionEditor';
import { syncTimeline, type CaptionForms, type CaptionTab } from './caption-tools';
import { parseCaptionFile } from './caption-files';
import { TranslateDialog } from './TranslateDialog';
import { QuickTranslateDialog, type QuickTranslateFile } from './QuickTranslateDialog';
import { GroupMergeDialog } from './GroupMergeDialog';
import { JobDetailDialog } from './JobDetailDialog';
import { OperationProgress } from './OperationProgress';
import { outputStem, type GroupVideo } from './group-merge';
import {
  defaultForm,
  demoProps,
  formSchema,
  videoPropsDraftSchema,
  captionDraftSchema,
  type FormSettings,
  type Caption,
} from '../src/schema';
import {
  isTranslationBackend,
  translationBackends,
  translationLanguages,
  translationLanguageLabel,
  type TranslationBackend,
  type TranslationBackendStatus,
  type TranslationLanguage,
} from '../src/translation-languages';
import type { Asset } from '../server/assets';
import type { Job } from '../server/batch';
import type { MergeRecord } from '../server/merge';
import type { CaptionMergeRecord } from '../server/caption-merge';
import type { Operation } from '../server/operations';
import { api, uploadFiles } from './api';
import { loadNameMap, mappedTitle, stemName } from './name-map';
import { canSaveAs, fileNameFromUrl, saveAs } from './save-file';
import {
  jobLabels,
  isRunning,
  canEditJob,
  canSetReview,
  canSetTranslation,
  translationPreviewUrl,
  matchesJobFilter,
  isJobSelectable,
  toggleSceneSelection,
  draftSignature,
  hasAsrChanges,
  hasUnsavedAsrRestore,
  transcriptionProblem,
  localUrl,
  captionProblem,
  bytes,
  formatDuration,
  formatDurationCompact,
  totalDurationMs,
  durationTooltip,
  efficiencyRatio,
  formatEfficiencyRatio,
  presetImageUrls,
  videoFileName,
  srtFileName,
  createdAtLabel,
  operationKindForBusy,
  type Model,
  type Backend,
  type SettingsTab,
  type JobFilter,
  type BatchScene,
} from './ui-state';
/** 一键删除的产物类别；每类只删除自己的产物与记录。 */
type ProductKind = 'video' | 'captions' | 'translations';
type PendingAsset = Asset & { title: string };
type Editor = { jobId: string; settings: FormSettings; lines: Caption[]; baseline: string };
type CaptionDraft = { jobId: string; lines: Caption[] };
type Notice = { text: string; error: boolean };
type JobActionResult = { changed: number; errors: { id: string; error: string }[] };
type TranslateBatchResult = {
  results: { id: string }[];
  errors: { id: string; error: string }[];
};
type MergeGroupsResult = {
  merges: MergeRecord[];
  captionMerges: CaptionMergeRecord[];
  errors: { group: number; error: string }[];
};
type CaptionMergeResult = { merge: CaptionMergeRecord; warning: string };
type CaptionGroupMergeResult = {
  captionMerges: CaptionMergeRecord[];
  errors: { group: number; error: string }[];
};
type MergeResult = {
  merge: MergeRecord;
  captionMerge?: CaptionMergeRecord;
  warning?: string;
  captionError?: string;
};
export function App() {
  const [batchSettings, setBatchSettings] = useState<FormSettings>(defaultForm);
  const [pendingFiles, setPendingFiles] = useState<PendingAsset[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]),
    [merges, setMerges] = useState<MergeRecord[]>([]),
    [captionMerges, setCaptionMerges] = useState<CaptionMergeRecord[]>([]),
    [operations, setOperations] = useState<Operation[]>([]),
    [models, setModels] = useState<Model[]>([]),
    [backend, setBackend] = useState<Backend>();
  const [editor, setEditor] = useState<Editor | null>(null),
    [selectedId, setSelectedId] = useState<string>();
  const [tab, setTab] = useState<SettingsTab>('video'),
    [filter, setFilter] = useState<JobFilter>('all'),
    [search, setSearch] = useState('');
  const [batchScene, setBatchScene] = useState<BatchScene>('schedule'),
    // 每个批量场景各用一份独立选中列表：切换场景不会带走或覆盖别处的勾选。
    [scheduleSelection, setScheduleSelection] = useState<string[]>([]),
    [translateSelection, setTranslateSelection] = useState<string[]>([]),
    [mergeSelection, setMergeSelection] = useState<string[]>([]),
    [captionSelection, setCaptionSelection] = useState<string[]>([]),
    [batchTranslateOpen, setBatchTranslateOpen] = useState(false),
    [groupMergeOpen, setGroupMergeOpen] = useState(false),
    [captionGroupMergeOpen, setCaptionGroupMergeOpen] = useState(false),
    [mergeWithCaptions, setMergeWithCaptions] = useState(false),
    [translateMerged, setTranslateMerged] = useState(false);
  const [connected, setConnected] = useState(false),
    [busy, setBusy] = useState<string | null>(null),
    [progress, setProgress] = useState(0),
    [drag, setDrag] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null),
    [studioBusy, setStudioBusy] = useState(false),
    [studioUrl, setStudioUrl] = useState('');
  const [translateJobId, setTranslateJobId] = useState<string | null>(null),
    [translateCaptionMergeId, setTranslateCaptionMergeId] = useState<string | null>(null),
    [translateLang, setTranslateLang] = useState<string>(defaultForm.translateLanguage);
  const [detailJobId, setDetailJobId] = useState<string | null>(null);
  const [quickTranslateOpen, setQuickTranslateOpen] = useState(false),
    [quickBusy, setQuickBusy] = useState(false),
    [quickResultText, setQuickResultText] = useState(''),
    [quickResultFile, setQuickResultFile] = useState<QuickTranslateFile | null>(null);
  const [translateBackend, setTranslateBackend] = useState<TranslationBackend>(() => {
    try {
      const saved = localStorage.getItem('acv-translate-backend');
      return saved && isTranslationBackend(saved) ? saved : 'deepl';
    } catch {
      return 'deepl';
    }
  });
  const [translateBackends, setTranslateBackends] = useState<TranslationBackendStatus[]>([]);
  // 两份弹窗编辑区数据（打开时从已保存字幕复制）；草稿只在「暂存并预览」后产生。
  const [captionForm, setCaptionForm] = useState<Caption[] | null>(null),
    [captionDraft, setCaptionDraft] = useState<CaptionDraft | null>(null),
    [translationForm, setTranslationForm] = useState<Caption[] | null>(null),
    [translationSaved, setTranslationSaved] = useState<Caption[] | null>(null),
    [translationDraft, setTranslationDraft] = useState<CaptionDraft | null>(null),
    [translationLoadError, setTranslationLoadError] = useState(''),
    // 译文落盘后给主窗口预览地址加版本号，触发重新读取（URL 本身不变）。
    [translationVersion, setTranslationVersion] = useState(0),
    [captionTab, setCaptionTab] = useState<CaptionTab>('original'),
    [presetName, setPresetName] = useState('');
  const [presets, setPresets] = useState<Record<string, FormSettings>>(() => {
    try {
      return JSON.parse(localStorage.getItem('acv-presets') ?? '{}');
    } catch {
      return {};
    }
  });
  const audioInput = useRef<HTMLInputElement>(null),
    titleInput = useRef<HTMLInputElement>(null),
    backgroundInput = useRef<HTMLInputElement>(null);
  // 译文 SRT 是异步读取的，用递增 token 丢弃切任务 / 关闭弹窗后的旧结果。
  const captionSession = useRef(0);
  const lastValid = useRef<FormSettings>(defaultForm);
  const form = editor?.settings ?? batchSettings;
  const selected = jobs.find((job) => job.id === selectedId),
    editing = jobs.find((job) => job.id === editor?.jobId),
    translateTarget = jobs.find((job) => job.id === translateJobId),
    translateTargetMerge = captionMerges.find((record) => record.id === translateCaptionMergeId),
    detailJob = jobs.find((job) => job.id === detailJobId);
  const parsedForm = formSchema.safeParse(form);
  const formError = parsedForm.success
    ? ''
    : parsedForm.error.issues.map((issue) => issue.message).join('；');
  const dirty = Boolean(
    editor && (!parsedForm.success || draftSignature(form, editor.lines) !== editor.baseline),
  );
  const asrChanged = Boolean(editing && hasAsrChanges(editing, form));
  const asrRestorePending = Boolean(editing && hasUnsavedAsrRestore(editing, form, dirty));
  const asrProblem = transcriptionProblem(form, models, backend);
  const activeDraft = captionDraft?.jobId === editor?.jobId ? captionDraft : null;
  const activeTranslationDraft = translationDraft?.jobId === editor?.jobId ? translationDraft : null;
  const captionDialogOpen = Boolean(captionForm && editor && editing?.props);
  /** 任一弹窗打开时隐藏悬浮入口，避免遮罩下的按钮抢焦点。 */
  const dialogOpen =
    captionDialogOpen ||
    Boolean(translateTarget || translateTargetMerge || detailJob) ||
    batchTranslateOpen ||
    groupMergeOpen ||
    captionGroupMergeOpen ||
    quickTranslateOpen;
  const translationAvailable = Boolean(editing?.translation?.url && translationSaved);
  const captionForms: CaptionForms = {
    original: captionForm ?? [],
    translation: translationForm ?? [],
  };
  const captionSaved: CaptionForms = {
    original: editing?.props?.lines ?? [],
    translation: translationSaved ?? [],
  };
  const captionDrafts: Record<CaptionTab, Caption[] | null> = {
    original: activeDraft?.lines ?? null,
    translation: activeTranslationDraft?.lines ?? null,
  };
  const captionBaseline = (which: CaptionTab) => captionDrafts[which] ?? captionSaved[which];
  const captionFormChanged = (which: CaptionTab) =>
    JSON.stringify(captionForms[which]) !== JSON.stringify(captionBaseline(which));
  // 基础校验（空文字、越界时间）；顺序/重叠与字数限制由弹窗内的开关决定。
  const captionError =
    captionForm && editing?.props
      ? captionProblem(captionForms[captionTab], editing.props.durationMs, { noOverlap: false })
      : '';
  const captionBothError =
    captionForm && editing?.props
      ? captionProblem(captionForms.original, editing.props.durationMs, { noOverlap: false }) ||
        (translationAvailable
          ? captionProblem(captionForms.translation, editing.props.durationMs, { noOverlap: false })
          : '')
      : '';
  const lock = Boolean(busy);
  // 只认当前 busy 标签对应的操作，避免别处进行的同类操作串到弹窗。
  const operationKind = operationKindForBusy(busy);
  const activeOperation = operationKind
    ? operations.find((item) => item.kind === operationKind)
    : undefined;
  const barProgress = Boolean(
    busy && ['merge', 'caption-merge', 'caption-for-merge'].includes(busy),
  );
  const editable = Boolean(editing && canEditJob(editing));
  // 转录失败等还没有字幕的任务无法渲染，编辑区的主操作应为重新转录。
  const missingCaptions = Boolean(editor && editing && !editing.props);
  const editActionDisabled = lock || !connected || !editable || Boolean(formError);
  const retranscribeDisabled = editActionDisabled || Boolean(asrProblem);
  const renderDisabled =
    editActionDisabled || !editing?.props || asrChanged || Boolean(captionBothError);
  const inform = (text: string, error = false) => setNotice({ text, error });
  /** 译文产物 URL 不变，用 createdAt + 本地保存次数绕过静态缓存与 React effect 依赖。 */
  const translationReadUrl = (url: string, createdAt?: string) =>
    `${url}?v=${encodeURIComponent((createdAt ?? '') + '.' + translationVersion)}`;
  /** 服务端把编排翻译置为完成后，同步编辑区里的这一个开关，不碰其它未保存设置。 */
  function syncSkippedTranslationSetting(id: string) {
    setEditor((old) => {
      if (!old || old.jobId !== id) return old;
      const settings = { ...old.settings, translateAfterRender: false };
      let baseline = old.baseline;
      try {
        const saved = JSON.parse(old.baseline) as { settings: FormSettings; lines: Caption[] };
        baseline = draftSignature({ ...saved.settings, translateAfterRender: false }, saved.lines);
      } catch {}
      return { ...old, settings, baseline };
    });
  }
  const patch = (value: Partial<FormSettings>) => {
    if (editor)
      setEditor((old) => (old ? { ...old, settings: { ...old.settings, ...value } } : old));
    else setBatchSettings((old) => ({ ...old, ...value }));
  };
  const refreshModels = async () => {
    try {
      setModels((await api<{ models: Model[] }>('/api/models/list')).models);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    }
  };
  const refreshBackend = async () => {
    try {
      setBackend(await api<Backend>('/api/backends'));
    } catch (error) {
      inform(String(error), true);
    }
  };
  const refreshTranslateBackends = async () => {
    try {
      const result = await api<{ backends: TranslationBackendStatus[] }>(
        '/api/translate/backends',
        undefined,
        15000,
      );
      setTranslateBackends(result.backends);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    }
  };
  const selectTranslationBackend = (value: TranslationBackend) => {
    setTranslateBackend(value);
    try {
      localStorage.setItem('acv-translate-backend', value);
    } catch {}
  };
  useEffect(() => {
    void refreshModels();
    void refreshBackend();
    void refreshTranslateBackends();
    const source = new EventSource('/api/batch/status');
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        setJobs(payload.jobs);
        setMerges(payload.merges ?? []);
        setCaptionMerges(payload.captionMerges ?? []);
        setOperations(payload.operations ?? []);
        setConnected(true);
      } catch {
        setConnected(false);
      }
    };
    // 进度变化走轻量事件，不重复解析 1MB 级的任务快照。
    source.addEventListener('operations', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data);
        setOperations(payload.operations ?? []);
      } catch {}
    });
    source.onerror = () => setConnected(false);
    const interval = setInterval(() => void refreshModels(), 5000);
    return () => {
      source.close();
      clearInterval(interval);
    };
  }, []);
  useEffect(() => {
    if (!dirty && !captionDraft && !translationDraft) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, captionDraft, translationDraft]);
  useEffect(() => {
    const valid = new Set(jobs.map((job) => job.id));
    // 任务被删除后四份独立选中列表都要剔除失效 id，避免「清空选择」计数虚高。
    for (const setSelection of [
      setScheduleSelection,
      setTranslateSelection,
      setMergeSelection,
      setCaptionSelection,
    ])
      setSelection((old) => {
        const next = old.filter((id) => valid.has(id));
        return next.length === old.length ? old : next;
      });
  }, [jobs]);
  const previewProps = useMemo(() => {
    const source = selected?.props ?? demoProps;
    const raw = editor?.settings ?? (selected?.props ? selected.settings : batchSettings);
    const validated = formSchema.safeParse(raw);
    if (validated.success) lastValid.current = validated.data;
    const settings = validated.success ? validated.data : lastValid.current;
    // 工作台预览始终使用任务已保存的字幕，校对草稿只作用于弹窗内预览。
    const lines = source.lines.filter((line) => captionDraftSchema.safeParse(line).success);
    return videoPropsDraftSchema.parse({
      ...source,
      ...settings,
      audioSrc: localUrl(source.audioSrc),
      durationMs: source.durationMs,
      lines,
      title: editor
        ? settings.title
        : selected?.props
          ? selected.title
          : settings.title || demoProps.title,
      bgImage: settings.bgImage ? localUrl(settings.bgImage) : null,
      titleImage: settings.titleImage ? localUrl(settings.titleImage) : null,
    });
  }, [editor, selected, batchSettings]);
  // 弹窗预览使用暂存的草稿；未暂存时仍显示任务已保存的字幕。
  const captionPreviewProps = useMemo(() => {
    const lines = (activeDraft?.lines ?? editing?.props?.lines ?? []).filter(
      (line) => captionDraftSchema.safeParse(line).success,
    );
    return videoPropsDraftSchema.parse({ ...previewProps, lines });
  }, [previewProps, activeDraft, editing]);
  function canLeave() {
    if (lock) return false;
    if (!dirty) return true;
    return window.confirm(
      asrRestorePending
        ? '转录参数已在编辑区改回，但还没有保存。放弃草稿后任务仍按已保存的（改过的）参数处理，开始任务时会重新转录并覆盖校对文本。建议先点「保存修改」把参数改回来。确定放弃并切换吗？'
        : '当前任务有未保存修改。放弃草稿并切换吗？',
    );
  }
  function resetCaptionSession() {
    captionSession.current += 1;
    setCaptionForm(null);
    setCaptionDraft(null);
    setTranslationForm(null);
    setTranslationSaved(null);
    setTranslationDraft(null);
    setTranslationLoadError('');
    setCaptionTab('original');
  }
  /** 打开校对弹窗时两边都从已保存产物读取；译文 SRT 异步加载后填入翻译表单。 */
  function initCaptionSession(job: Job) {
    if (!job.props) return;
    const token = ++captionSession.current;
    setCaptionDraft(null);
    setTranslationDraft(null);
    setCaptionTab('original');
    setCaptionForm(job.props.lines.map((line) => ({ ...line })));
    setTranslationForm(null);
    setTranslationSaved(null);
    setTranslationLoadError('');
    const url = job.translation?.url;
    if (!url) return;
    void (async () => {
      try {
        const response = await fetch(translationReadUrl(url, job.translation?.createdAt));
        if (!response.ok) throw new Error('译文字幕文件不可用');
        const lines = parseCaptionFile(
          await response.text(),
          'translation.srt',
          [],
          job.props!.durationMs,
        );
        if (captionSession.current !== token) return;
        setTranslationSaved(lines);
        setTranslationForm(lines.map((line) => ({ ...line })));
      } catch (error) {
        if (captionSession.current !== token) return;
        setTranslationLoadError(error instanceof Error ? error.message : '译文字幕加载失败');
      }
    })();
  }
  function newBatch() {
    if (!canLeave()) return;
    setEditor(null);
    setSelectedId(undefined);
    resetCaptionSession();
    setNotice(null);
  }
  function openCaption() {
    if (!editor || !editing?.props || lock) return;
    // 每次打开都读取已保存字幕，而不是上次未保存的草稿。
    initCaptionSession(editing);
  }
  function openJob(job: Job, caption = false) {
    if (job.id === editor?.jobId) {
      if (caption) openCaption();
      return;
    }
    if (!canLeave()) return;
    resetCaptionSession();
    setSelectedId(job.id);
    setNotice(null);
    if (!canEditJob(job)) {
      setEditor(null);
      return;
    }
    const settings = formSchema.parse({ ...job.settings, title: job.title }),
      lines = job.props?.lines.map((line) => ({ ...line })) ?? [];
    setEditor({ jobId: job.id, settings, lines, baseline: draftSignature(settings, lines) });
    setTab('video');
    if (caption) initCaptionSession(job);
  }
  async function upload(files: File[], target: 'audio' | 'title' | 'background' = 'audio') {
    if (!files.length || lock) return;
    setBusy('upload');
    setProgress(0);
    setNotice(null);
    try {
      const result = await uploadFiles(files, setProgress);
      if (target === 'audio') {
        const nameMap = await loadNameMap();
        setPendingFiles((old) => [
          ...old,
          ...result.assets
            .filter((asset) => asset.kind === 'audio')
            .map((asset) => ({ ...asset, title: mappedTitle(nameMap, asset.name) })),
        ]);
        if (result.assets.some((asset) => asset.kind === 'image'))
          inform('图片请在画面设置中上传。');
      } else {
        const image = result.assets.find((asset) => asset.kind === 'image');
        if (image) patch(target === 'title' ? { titleImage: image.url } : { bgImage: image.url });
      }
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function submit() {
    if (lock || asrProblem || formError || !pendingFiles.length) return;
    setBusy('submit');
    setNotice(null);
    try {
      const result = await api<{ jobs: Job[] }>('/api/batch', {
        settings: formSchema.parse(batchSettings),
        files: pendingFiles.map((asset) => ({
          assetId: asset.id,
          title: asset.title || batchSettings.title || stemName(asset.name),
        })),
      });
      setPendingFiles([]);
      setSelectedId(result.jobs[0]?.id);
      setEditor(null);
      setFilter('all');
      setSearch('');
      inform(
        '已提交 ' +
          result.jobs.length +
          ' 个任务' +
          (batchSettings.review ? '，转录完成后在队列中校对。' : '。') +
          (batchSettings.translateAfterRender
            ? '渲染完成后会按「设置 → 翻译」自动生成译文字幕。'
            : ''),
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function saveTask(
    render = false,
    retranscribe = false,
    captionOverride?: Caption[],
    closeCaptionDialog = false,
    /** 同一次调用链里服务端刚改过的设置（如跳过编排翻译），避免用旧快照回写。 */
    settingsOverride?: FormSettings,
  ) {
    if (!editor || !editing || lock) return;
    if (
      retranscribe &&
      editing.props &&
      !window.confirm(
        '重新转录将用模型重新生成字幕。现有草稿和校对文本不会用于新的转录，旧成片文件保留。继续吗？',
      )
    )
      return;
    setBusy('save');
    setNotice(null);
    try {
      const updated = await api<Job>('/api/jobs/' + editor.jobId + '/edit', {
        settings: formSchema.parse(settingsOverride ?? editor.settings),
        lines: editing.props ? (captionOverride ?? editor.lines) : undefined,
        render,
        retranscribe,
      });
      setJobs((old) => old.map((job) => (job.id === updated.id ? updated : job)));
      const settings = formSchema.parse({ ...updated.settings, title: updated.title });
      const lines = updated.props?.lines.map((line) => ({ ...line })) ?? [];
      // 只有提交重新转录（任务随即进入处理中、不再可编辑）才退出编辑区。
      // 转录失败还没有字幕时保存后要留在编辑区，继续在同一侧点「重新转录此任务」。
      if (retranscribe) {
        setEditor(null);
        resetCaptionSession();
      } else {
        setEditor({
          jobId: updated.id,
          settings,
          lines,
          baseline: draftSignature(settings, lines),
        });
        if (captionForm && !closeCaptionDialog)
          setCaptionForm(lines.map((line) => ({ ...line })));
      }
      setCaptionDraft(null);
      if (closeCaptionDialog) resetCaptionSession();
      inform(
        render
          ? retranscribe
            ? '已提交重新转录。'
            : '已提交渲染，保留当前任务预览和设置；旧成片不会覆盖。'
          : captionForm
            ? '草稿已保存为任务字幕，工作台预览与后续渲染都会使用这份字幕。'
            : !updated.props
              ? '修改已保存；点「重新转录此任务」按当前设置重新生成字幕。'
              : '修改已保存；点击渲染生成新成片。',
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function submitQuickText(text: string) {
    setQuickBusy(true);
    setNotice(null);
    setQuickResultText('');
    setQuickResultFile(null);
    try {
      const result = await api<{ text: string }>('/api/quick-translate/text', {
        text,
        targetLanguage: translateLang,
        backend: translateBackend,
      });
      setQuickResultText(result.text);
      inform('快捷翻译完成，译文已在弹窗中展示。');
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setQuickBusy(false);
    }
  }
  async function submitQuickFile(file: File) {
    setQuickBusy(true);
    setNotice(null);
    setQuickResultText('');
    setQuickResultFile(null);
    try {
      const form = new FormData();
      form.append('targetLanguage', translateLang);
      form.append('backend', translateBackend);
      form.append('file', file);
      const response = await fetch('/api/quick-translate/file', {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(600000),
      });
      const json = (await response.json()) as {
        error?: string;
        name?: string;
        url?: string;
        text?: string;
      };
      if (!response.ok) throw new Error(json.error ?? '请求失败');
      setQuickResultFile({ name: json.name!, url: json.url! });
      setQuickResultText(json.text ?? '');
      inform('译文文件已生成，可在弹窗中下载。');
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setQuickBusy(false);
    }
  }
  async function downloadQuickFile(url: string, name: string) {
    if (!canSaveAs()) return fallbackDownload(url, name);
    const outcome = await saveAs(url, name);
    if (outcome === 'saved') inform('已另存为 ' + name);
    else if (outcome === 'error') {
      inform('另存为失败，已改用浏览器下载', true);
      fallbackDownload(url, name);
    }
  }
  async function translateJob(job: Job) {
    if (lock) return;
    setBusy('translate');
    setNotice(null);
    try {
      const result = await api<{ language: string; url: string; backend: TranslationBackend }>(
        '/api/jobs/' + job.id + '/translate',
        { targetLanguage: translateLang, backend: translateBackend },
      );
      const label = translationBackends.find((item) => item.id === result.backend)?.short ?? result.backend;
      inform(
        `已用 ${label} 生成${translationLanguageLabel(result.language)}字幕并替换该任务原有译文，可在任务行下载；原字幕与成片不变。`,
      );
      if (job.settings.translateAfterRender) syncSkippedTranslationSetting(job.id);
      setTranslationVersion((old) => old + 1);
      setTranslateJobId(null);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
      void refreshTranslateBackends();
    }
  }
  async function translateSelectedJobs() {
    if (lock) return;
    const ids = selectedTranslateJobs
      .filter((job) => job.props?.lines.length)
      .map((job) => job.id);
    if (!ids.length) {
      inform('选中的任务还没有字幕，转录完成后才能翻译。', true);
      return;
    }
    setBusy('translate-batch');
    setNotice(null);
    try {
      const result = await api<TranslateBatchResult>('/api/jobs/translate-batch', {
        ids,
        targetLanguage: translateLang,
        backend: translateBackend,
      });
      const label =
        translationBackends.find((item) => item.id === translateBackend)?.short ?? translateBackend;
      inform(
        `已用 ${label} 为 ${result.results.length} 个任务生成` +
          `${translationLanguageLabel(translateLang)}字幕，每个任务只保留最新译文。` +
          (result.errors.length
            ? ` ${result.errors.length} 个任务失败：${result.errors[0].error}`
            : ''),
        result.errors.length > 0,
      );
      for (const id of result.results.map((item) => item.id)) {
        const job = jobs.find((item) => item.id === id);
        if (job?.settings.translateAfterRender) syncSkippedTranslationSetting(id);
      }
      setTranslationVersion((old) => old + 1);
      setBatchTranslateOpen(false);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
      void refreshTranslateBackends();
    }
  }
  async function batchJobAction(action: 'cancel' | 'start' | 'delete', all: boolean) {
    if (lock) return;
    const ids = all ? undefined : scheduleSelection;
    if (!all && !ids?.length) {
      inform('请先选中任务。', true);
      return;
    }
    if (
      action === 'delete' &&
      !window.confirm(
        `确定删除${all ? '所有任务' : '选中的 ' + ids!.length + ' 个任务'}吗？正在处理会中止，已生成的文件保留到下次清理。`,
      )
    )
      return;
    setBusy('batch-action');
    setNotice(null);
    try {
      const result = await api<JobActionResult>('/api/jobs/actions', { action, ids });
      if (action === 'delete') {
        const failed = new Set(result.errors.map((item) => item.id));
        const removed = new Set((ids ?? jobs.map((job) => job.id)).filter((id) => !failed.has(id)));
        setJobs((old) => old.filter((job) => !removed.has(job.id)));
        if (editor && removed.has(editor.jobId)) {
          setEditor(null);
          resetCaptionSession();
        }
        if (selectedId && removed.has(selectedId)) setSelectedId(undefined);
        // 只剔除已删除任务，其它场景的选中项照旧保留。
        for (const setSelection of [
          setScheduleSelection,
          setTranslateSelection,
          setMergeSelection,
          setCaptionSelection,
        ])
          setSelection((old) => old.filter((id) => !removed.has(id)));
      }
      const labels = { cancel: '已取消', start: '已开始', delete: '已删除' };
      inform(
        labels[action] +
          ` ${result.changed} 个任务` +
          (result.errors.length ? `，${result.errors.length} 个失败：${result.errors[0].error}` : ''),
        result.errors.length > 0,
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  /** 合并成片后接着合并字幕时使用的选项；译文只作用于合并结果。 */
  function captionOptions() {
    return {
      captions: translateMerged
        ? { translate: { targetLanguage: translateLang, backend: translateBackend } }
        : {},
    };
  }
  function addCaptionMerges(records: CaptionMergeRecord[]) {
    if (!records.length) return;
    const created = new Set(records.map((record) => record.id));
    setCaptionMerges((old) => [
      ...records,
      ...old.filter((record) => !created.has(record.id)),
    ]);
  }
  async function createGroupMerges(groups: string[][]) {
    if (lock || !groups.length) return;
    setBusy('merge-groups');
    setNotice(null);
    try {
      const result = await api<MergeGroupsResult>('/api/merges/groups', {
        groups,
        ...(mergeWithCaptions ? captionOptions() : {}),
      });
      const created = new Set(result.merges.map((merge) => merge.id));
      setMerges((old) => [...result.merges, ...old.filter((item) => !created.has(item.id))]);
      addCaptionMerges(result.captionMerges ?? []);
      setGroupMergeOpen(false);
      setMergeSelection([]);
      inform(
        `已按 ${result.merges.length} 个分组创建合并成片，可在「合并成片」中下载；原视频不变。` +
          (result.captionMerges?.length
            ? ` 同时生成 ${result.captionMerges.length} 份对应合并字幕。`
            : '') +
          (result.errors.length
            ? ` ${result.errors.length} 个分组失败：第 ${result.errors[0].group} 组 ${result.errors[0].error}`
            : ''),
        result.errors.length > 0,
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function createCaptionGroupMerges(groups: string[][]) {
    if (lock || !groups.length) return;
    setBusy('caption-merge-groups');
    setNotice(null);
    try {
      const result = await api<CaptionGroupMergeResult>('/api/caption-merges/groups', {
        groups,
        ...(translateMerged
          ? { translate: { targetLanguage: translateLang, backend: translateBackend } }
          : {}),
      });
      addCaptionMerges(result.captionMerges);
      setCaptionGroupMergeOpen(false);
      setCaptionSelection([]);
      inform(
        `已按 ${result.captionMerges.length} 个分组创建合并字幕，可在「合并字幕」中下载；原任务字幕不变。` +
          (result.errors.length
            ? ` ${result.errors.length} 个分组失败：第 ${result.errors[0].group} 组 ${result.errors[0].error}`
            : ''),
        result.errors.length > 0,
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function jobAction(job: Job, kind: 'cancel' | 'retry') {
    if (lock) return;
    if (editor?.jobId === job.id) {
      if (!canLeave()) return;
      setEditor(null);
      resetCaptionSession();
    }
    setBusy('job');
    setNotice(null);
    try {
      const updated = await api<Job>('/api/jobs/' + job.id + '/' + kind, {});
      setJobs((old) => old.map((j) => (j.id === job.id ? updated : j)));
    } catch (error) {
      inform(String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function deleteJob(job: Job) {
    if (lock) return;
    if (
      !window.confirm(
        '确定删除任务「' +
          job.name +
          '」吗？任务记录会从队列移除并丢弃未保存草稿；正在处理会中止，已生成的 MP4 / SRT 文件保留到下次清理。',
      )
    )
      return;
    setBusy('delete');
    setNotice(null);
    try {
      await api('/api/jobs/' + job.id + '/delete', {});
      setJobs((old) => old.filter((j) => j.id !== job.id));
      if (selectedId === job.id || editor?.jobId === job.id) {
        setSelectedId(undefined);
        setEditor(null);
        resetCaptionSession();
      }
      inform('已删除任务「' + job.name + '」。');
    } catch (error) {
      inform(String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function setJobReview(job: Job, review: boolean) {
    if (lock) return;
    setBusy('review');
    setNotice(null);
    try {
      const updated = await api<Job>('/api/jobs/' + job.id + '/review', { review });
      setJobs((old) => old.map((j) => (j.id === job.id ? updated : j)));
    } catch (error) {
      inform(String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function setJobTranslation(job: Job, enabled: boolean) {
    if (lock) return;
    setBusy('translation');
    setNotice(null);
    try {
      const updated = await api<Job>('/api/jobs/' + job.id + '/translate-after-render', {
        enabled,
      });
      setJobs((old) => old.map((j) => (j.id === job.id ? updated : j)));
    } catch (error) {
      inform(String(error), true);
    } finally {
      setBusy(null);
    }
  }
  /** 场景与选中列表一一对应：行内 checkbox、结果条移除与全选框共用这一个映射。 */
  function sceneSelectionSetter() {
    return batchScene === 'schedule'
      ? setScheduleSelection
      : batchScene === 'translate'
        ? setTranslateSelection
        : batchScene === 'merge'
          ? setMergeSelection
          : setCaptionSelection;
  }
  function toggleSceneJob(id: string) {
    sceneSelectionSetter()((old) =>
      old.includes(id) ? old.filter((item) => item !== id) : [...old, id],
    );
  }
  function moveMerge(index: number, delta: number) {
    const current = mergeJobs[index],
      other = mergeJobs[index + delta];
    if (!current || !other) return;
    // Swap by id on the valid selection only: a deleted job must not shift indices.
    setMergeSelection((old) => {
      const valid = new Set(mergeJobs.map((job) => job.id));
      const next = old.filter((id) => valid.has(id));
      const from = next.indexOf(current.id),
        to = next.indexOf(other.id);
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }
  async function mergeSelected() {
    if (lock || mergeJobs.length < 2) return;
    setBusy('merge');
    setNotice(null);
    try {
      const { merge, captionMerge, warning, captionError } = await api<MergeResult>('/api/merges', {
        ids: mergeJobs.map((job) => job.id),
        ...(mergeWithCaptions ? captionOptions() : {}),
      });
      setMerges((old) => [merge, ...old.filter((item) => item.id !== merge.id)]);
      if (captionMerge) addCaptionMerges([captionMerge]);
      setMergeSelection([]);
      inform(
        `已按选中顺序合并 ${merge.sources.length} 个视频（${formatDuration(merge.durationMs)}），可在「合并成片」中下载；原视频不变。` +
          (captionMerge ? ' 已按成片实测时长生成对应合并字幕。' : '') +
          (warning ? ' ' + warning : '') +
          (captionError ? ' 合并字幕失败：' + captionError : ''),
        Boolean(warning || captionError),
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function deleteMerge(record: MergeRecord) {
    if (lock || !window.confirm(`确定删除合并成片「${record.name}」吗？原视频不受影响。`)) return;
    setBusy('merge-delete');
    setNotice(null);
    try {
      await api('/api/merges/' + record.id + '/delete', {});
      setMerges((old) => old.filter((item) => item.id !== record.id));
      inform('已删除合并成片「' + record.name + '」。');
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  function clearSelection() {
    sceneSelectionSetter()([]);
  }
  /** 「批量操作」左侧的全选框：只作用于当前筛选 / 搜索列表里本场景可选项。 */
  function toggleSelectAll() {
    sceneSelectionSetter()((old) => toggleSceneSelection(batchScene, old, visibleJobs));
  }
  function moveCaption(index: number, delta: number) {
    const current = captionJobs[index],
      other = captionJobs[index + delta];
    if (!current || !other) return;
    setCaptionSelection((old) => {
      const valid = new Set(captionJobs.map((job) => job.id));
      const next = old.filter((id) => valid.has(id));
      const from = next.indexOf(current.id),
        to = next.indexOf(other.id);
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }
  async function mergeCaptionsSelected() {
    if (lock || captionJobs.length < 2) return;
    setBusy('caption-merge');
    setNotice(null);
    try {
      const result = await api<CaptionMergeResult>('/api/caption-merges', {
        ids: captionJobs.map((job) => job.id),
        ...(translateMerged
          ? { translate: { targetLanguage: translateLang, backend: translateBackend } }
          : {}),
      });
      const { merge } = result;
      setCaptionMerges((old) => [merge, ...old.filter((item) => item.id !== merge.id)]);
      setCaptionSelection([]);
      inform(
        `已按选中顺序合并 ${merge.sources.length} 份字幕（${merge.lines} 段 / ` +
          `${formatDuration(merge.durationMs)}），可在「合并字幕」中下载。` +
          (merge.translation
            ? `已另生成${translationLanguageLabel(merge.translation.language)}译文字幕。`
            : '') +
          (result.warning ? ' ' + result.warning : ''),
        Boolean(result.warning),
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  /** 从已有合并成片反向生成字幕：服务端校验顺序并复用该成片的实测时长。 */
  async function captionsForMerge(record: MergeRecord) {
    if (lock || record.sources.length < 2) return;
    setBusy('caption-for-merge');
    setNotice(null);
    try {
      const result = await api<CaptionMergeResult>('/api/caption-merges', {
        ids: record.sources.map((source) => source.id),
        mergeId: record.id,
        ...(translateMerged
          ? { translate: { targetLanguage: translateLang, backend: translateBackend } }
          : {}),
      });
      addCaptionMerges([result.merge]);
      inform(
        `已为成片「${record.name}」生成合并字幕（${result.merge.lines} 段），时间轴与该成片一致。` +
          (result.warning ? ' ' + result.warning : ''),
        Boolean(result.warning),
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  /** 对已生成的合并字幕事后翻译：服务端读回该 SRT，译文沿用合并时间轴。 */
  async function translateCaptionMerge(record: CaptionMergeRecord) {
    if (lock) return;
    setBusy('caption-merge-translate');
    setNotice(null);
    try {
      const result = await api<{ merge: CaptionMergeRecord }>(
        '/api/caption-merges/' + record.id + '/translate',
        { targetLanguage: translateLang, backend: translateBackend },
      );
      setCaptionMerges((old) =>
        old.map((item) => (item.id === result.merge.id ? result.merge : item)),
      );
      const label =
        translationBackends.find((item) => item.id === translateBackend)?.short ?? translateBackend;
      inform(
        `已用 ${label} 生成${translationLanguageLabel(translateLang)}合并字幕译文，可在「合并字幕」下载；原合并字幕与成片不变。`,
      );
      setTranslateCaptionMergeId(null);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
      void refreshTranslateBackends();
    }
  }
  async function deleteCaptionMerge(record: CaptionMergeRecord) {
    if (lock || !window.confirm(`确定删除合并字幕「${record.name}」吗？原任务字幕不受影响。`))
      return;
    setBusy('caption-merge-delete');
    setNotice(null);
    try {
      await api('/api/caption-merges/' + record.id + '/delete', {});
      setCaptionMerges((old) => old.filter((item) => item.id !== record.id));
      inform('已删除合并字幕「' + record.name + '」。');
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  /** 三个产物类别的一键删除：只清该类文件与记录，任务与其它类别保持不动。 */
  async function deleteAllProducts(kind: ProductKind) {
    if (lock) return;
    const config = productCleanup.find((item) => item.kind === kind)!;
    if (!config.count || !window.confirm(config.confirm)) return;
    setBusy(config.busy);
    setNotice(null);
    try {
      const result = await api<{ deleted: number }>(config.endpoint, {});
      if (kind === 'video') setMerges([]);
      else if (kind === 'captions') setCaptionMerges([]);
      else
        setCaptionMerges((old) =>
          old.map((record) => ({ ...record, translation: undefined })),
        );
      inform(`已删除 ${result.deleted} 份${config.label}；任务与其它类别的产物不受影响。`);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  function fallbackDownload(url: string, name: string) {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }
  async function saveFile(event: ReactMouseEvent<HTMLAnchorElement>, url: string, name: string) {
    // Unsupported browsers keep the plain <a download> behaviour.
    if (!canSaveAs()) return;
    event.preventDefault();
    const outcome = await saveAs(url, name);
    if (outcome === 'saved') inform('已另存为 ' + name);
    else if (outcome === 'error') {
      inform('另存为失败，已改用浏览器下载', true);
      fallbackDownload(url, name);
    }
  }
  async function modelAction(kind: 'download' | 'cancel', id: string) {
    try {
      await api('/api/models/' + kind, { id });
      await refreshModels();
    } catch (error) {
      inform(String(error), true);
    }
  }
  async function restoreOriginal(which: CaptionTab) {
    if (!captionForm || !editor || lock) return;
    if (which === 'translation') {
      if (!translationSaved) return;
      if (
        !window.confirm('还原译文会替换翻译编辑区当前的文字和时间轴，暂存并保存后才会写入译文文件。继续吗？')
      )
        return;
      setTranslationForm(translationSaved.map((line) => ({ ...line })));
      inform('任务已保存的译文已填入翻译编辑区；点击「暂存并预览」后再保存。');
      return;
    }
    if (!editing?.sourceCaptions) return;
    if (
      !window.confirm(
        '还原原始分段会替换编辑区当前的文字和时间轴，暂存并保存后才会写入任务。继续吗？',
      )
    )
      return;
    setBusy('restore');
    try {
      const result = await api<{ lines: Caption[] }>(
        '/api/jobs/' + editor.jobId + '/original-segments',
        {},
      );
      setCaptionForm(result.lines);
      inform('原始模型分段已填入编辑区；点击「暂存并预览」后再保存。');
    } catch (error) {
      inform(String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function openStudio() {
    const popup = window.open('about:blank', 'audio-caption-remotion-studio');
    setStudioBusy(true);
    try {
      const result = await api<{ url: string }>('/api/studio/open', { inputProps: previewProps });
      setStudioUrl(result.url);
      if (popup) popup.location.href = result.url;
      inform('工作台已加载当前预览，工作台内修改不会自动回写任务。');
    } catch (error) {
      popup?.close();
      inform(String(error), true);
    } finally {
      setStudioBusy(false);
    }
  }
  async function savePreset() {
    if (lock) return;
    try {
      const settings = formSchema.parse(form),
        name = presetName.trim();
      if (!name) {
        inform('请填写预设名称。', true);
        return;
      }
      if (presets[name] && !window.confirm('已存在同名预设，要替换吗？')) return;
      setBusy('preset');
      const saved = await api<{ settings: FormSettings }>('/api/presets/assets', {
        settings,
        keep: presetImageUrls(presets, name),
        replace: presets[name] ? presetImageUrls({ [name]: presets[name] }) : [],
      });
      const updated = { ...presets, [name]: formSchema.parse(saved.settings) };
      localStorage.setItem('acv-presets', JSON.stringify(updated));
      setPresets(updated);
      setPresetName('');
      inform('预设已保存到当前浏览器，图片素材已复制到独立目录。');
    } catch (error) {
      inform(String(error), true);
    } finally {
      setBusy(null);
    }
  }
  /** 暂存只作用于当前 tab；锁定时间轴时原始 tab 的暂存还会同步并暂存翻译 tab。 */
  function stageDraft(lockTimeline = false): boolean {
    // 只校验当前 tab：另一 tab 的校验问题不该让这里的暂存静默失败。
    if (!captionForm || !editor || !editing?.props || lock || captionError) return false;
    const jobId = editor.jobId;
    if (captionTab === 'translation') {
      setTranslationDraft({ jobId, lines: captionForms.translation.map((line) => ({ ...line })) });
      inform('翻译草稿已暂存，视频上勾选「翻译字幕预览」即可查看；点「保存字幕」才写入译文文件，不改任务状态。');
      return true;
    }
    setCaptionDraft({ jobId, lines: captionForms.original.map((line) => ({ ...line })) });
    if (
      lockTimeline &&
      translationAvailable &&
      captionForms.original.length === captionForms.translation.length
    ) {
      const synced = syncTimeline(captionForms.original, captionForms.translation);
      setTranslationForm(synced);
      setTranslationDraft({ jobId, lines: synced.map((line) => ({ ...line })) });
      inform('原始草稿已暂存；锁定时间轴已同步并暂存翻译字幕草稿，右侧可勾选「翻译字幕预览」。');
      return true;
    }
    inform('草稿已暂存，右侧预览已更新；点击「保存字幕」后才会写入任务。');
    return true;
  }
  function discardCaptionForm(which: CaptionTab) {
    const lines = captionBaseline(which).map((line) => ({ ...line }));
    if (which === 'original') setCaptionForm(lines);
    else setTranslationForm(lines);
  }
  function updateCaptionForms(next: CaptionForms) {
    setCaptionForm(next.original);
    if (translationAvailable) setTranslationForm(next.translation);
  }
  /** 译文落盘：只写回 job 已关联的 SRT，服务端不会改 Job.status。 */
  async function saveTranslation(lines: Caption[]): Promise<FormSettings | null> {
    if (!editor || !translationAvailable) return null;
    setBusy('save');
    try {
      const updated = await api<Job>('/api/jobs/' + editor.jobId + '/translation', { lines });
      setJobs((old) => old.map((job) => (job.id === updated.id ? updated : job)));
      // 服务端把编排翻译视为完成；同步编辑区设置，避免后续 saveTask 用旧快照把它复活。
      if (updated.settings.translateAfterRender === false)
        syncSkippedTranslationSetting(updated.id);
      setTranslationSaved(lines.map((line) => ({ ...line })));
      setTranslationForm(lines.map((line) => ({ ...line })));
      setTranslationDraft(null);
      setTranslationVersion((old) => old + 1);
      inform('译文字幕已保存，任务状态不变；工作台「翻译字幕预览」已同步最新译文。');
      return formSchema.parse(updated.settings);
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
      return null;
    } finally {
      setBusy(null);
    }
  }
  async function saveCurrentTab(which: CaptionTab) {
    if (lock || !editor) return;
    if (which === 'translation') {
      if (activeTranslationDraft) await saveTranslation(activeTranslationDraft.lines);
      return;
    }
    await saveTask(false, false, activeDraft?.lines);
  }
  /** 「保存并渲染」：两边字幕都落盘，译文先写回文件，再提交原始字幕与渲染。 */
  async function renderBothTabs() {
    if (lock || !editor || renderDisabled || captionBothError) return;
    // 两边都以当前编辑区数据落盘，避免草稿存在时丢掉最后一批未暂存修改。
    let settingsOverride: FormSettings | undefined;
    if (translationAvailable) {
      settingsOverride = (await saveTranslation(captionForms.translation)) ?? undefined;
      if (!settingsOverride) return;
    }
    await saveTask(true, false, captionForms.original, true, settingsOverride);
  }
  function finishEditing() {
    if (lock) return;
    const unsaved = [
      activeDraft || captionFormChanged('original') ? '原始' : '',
      translationAvailable && (activeTranslationDraft || captionFormChanged('translation'))
        ? '翻译'
        : '',
    ].filter(Boolean);
    if (
      unsaved.length &&
      !window.confirm(
        `${unsaved.join('、')}字幕还有未保存的草稿或修改，仍要退出校对吗？未保存内容将被丢弃。`,
      )
    )
      return;
    resetCaptionSession();
  }
  // Selection is an ordered list: the order of picks is the play order.
  const mergeJobs = mergeSelection
    .map((id) => jobs.find((job) => job.id === id))
    .filter((job): job is Job => Boolean(job?.output));
  const mergeOrder = new Map(mergeJobs.map((job, index) => [job.id, index + 1]));
  const captionJobs = captionSelection
    .map((id) => jobs.find((job) => job.id === id))
    .filter((job): job is Job => Boolean(job?.props?.lines.length));
  const captionOrder = new Map(captionJobs.map((job, index) => [job.id, index + 1]));
  const mergeById = new Map(merges.map((record) => [record.id, record]));
  // 每个场景只读自己的选中列表，切换场景时互不干扰。
  const sceneSelection =
    batchScene === 'schedule'
      ? scheduleSelection
      : batchScene === 'translate'
        ? translateSelection
        : batchScene === 'merge'
          ? mergeSelection
          : captionSelection;
  const selectionCount = sceneSelection.length;
  const selectedTranslateJobs = translateSelection
    .map((id) => jobs.find((job) => job.id === id))
    .filter((job): job is Job => Boolean(job));
  const groupVideos: GroupVideo[] = mergeJobs.map((job) => ({
    id: job.id,
    name: videoFileName(job),
    stem: outputStem(job.name),
  }));
  const groupCaptions: GroupVideo[] = captionJobs.map((job) => ({
    id: job.id,
    name: srtFileName(job),
    stem: outputStem(job.name),
  }));
  const sceneHint: Record<BatchScene, string> = {
    schedule: '选中任务做批量取消、开始与删除；带「所有」的操作不依赖选中。',
    translate: '选中有字幕的任务，按目标语言与后端批量生成译文字幕。',
    merge: '选中已生成的视频，按序号顺序无损拼接（不重编码），可同时生成对应合并字幕',
    captions: '选中有字幕且有成片的任务，文本按序号追加、时间轴按成片实测时长偏移，可分组批量合并',
  };
  const visibleJobs = [...jobs]
    .reverse()
    .filter(
      (job) =>
        matchesJobFilter(job, filter) &&
        (!search.trim() ||
          (job.name + ' ' + job.title).toLowerCase().includes(search.trim().toLowerCase())),
    );
  const selectableVisibleIds = visibleJobs
    .filter((job) => isJobSelectable(job, batchScene))
    .map((job) => job.id);
  const selectAllChecked =
    selectableVisibleIds.length > 0 &&
    selectableVisibleIds.every((id) => sceneSelection.includes(id));
  const selectAllIndeterminate =
    !selectAllChecked && selectableVisibleIds.some((id) => sceneSelection.includes(id));
  const translatedMerges = captionMerges.filter((record) => record.translation);
  const productCleanup: {
    kind: ProductKind;
    label: string;
    endpoint: string;
    busy: string;
    count: number;
    confirm: string;
  }[] = [
    {
      kind: 'video',
      label: '合成视频',
      endpoint: '/api/merges/delete-all',
      busy: 'merge-delete-all',
      count: merges.length,
      confirm: `确定一键删除全部 ${merges.length} 个合成视频吗？只删除已合成的成片与记录，任务、原始视频、合成字幕与译文都不受影响。`,
    },
    {
      kind: 'captions',
      label: '合成字幕',
      endpoint: '/api/caption-merges/delete-all',
      busy: 'caption-merge-delete-all',
      count: captionMerges.length,
      confirm: `确定一键删除全部 ${captionMerges.length} 份合成字幕吗？关联译文会随记录一并删除；合成视频与任务不受影响。`,
    },
    {
      kind: 'translations',
      label: '翻译合成字幕',
      endpoint: '/api/caption-merges/delete-translations',
      busy: 'caption-merge-translations-delete-all',
      count: translatedMerges.length,
      confirm: `确定一键删除全部 ${translatedMerges.length} 份翻译合成字幕吗？只清除译文字幕与其关联，合成字幕、合成视频与任务不受影响。`,
    },
  ];
  const [videoCleanup, captionsCleanup, translationsCleanup] = productCleanup;
  const activeCount = jobs.filter(isRunning).length,
    reviewCount = jobs.filter((job) => matchesJobFilter(job, 'review')).length;
  const taskRunning = Boolean(editing && isRunning(editing));
  const renderLabel = taskRunning
    ? '正在处理…'
    : missingCaptions
      ? dirty
        ? '保存并重新转录'
        : '重新转录此任务'
      : dirty
        ? '保存并渲染'
        : editing?.status === 'done'
          ? '重新渲染'
          : '渲染此任务';
  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>音频字幕视频</h1>
        <div className="header-status">
          <span className={connected ? 'connected' : 'disconnected'}>
            {connected ? '服务已连接' : '连接中…'}
          </span>
          <span>本地运行</span>
        </div>
      </header>
      <main className="workspace">
        <aside className="controls panel">
          <div className="mode-header">
            <div>
              <h2>{editor ? '编辑任务' : '新批次'}</h2>
              <span className="mode-state">
                {editor
                  ? taskRunning
                    ? jobLabels[editing!.status]
                    : dirty
                      ? '未保存'
                      : '已保存'
                  : '共享制作设置'}
              </span>
            </div>
            {editor && <p title={editing?.name}>{editing?.name}</p>}
            {editor ? (
              <button className="text-button" disabled={lock} onClick={newBatch}>
                返回新批次{pendingFiles.length ? ' · ' + pendingFiles.length + ' 个音频待提交' : ''}
              </button>
            ) : (
              selectedId && (
                <button className="text-button" onClick={newBatch}>
                  预览共享设置
                </button>
              )
            )}
          </div>
          <div className="controls-scroll">
            {!editor && (
              <section className="import-section">
                <div className="section-label">
                  音频<span>{pendingFiles.length} 个待提交</span>
                </div>
                <div
                  className={'dropzone' + (drag ? ' dragging' : '')}
                  role="button"
                  tabIndex={lock ? -1 : 0}
                  aria-disabled={lock}
                  onClick={() => !lock && audioInput.current?.click()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !lock) audioInput.current?.click();
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDrag(true);
                  }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDrag(false);
                    void upload(Array.from(event.dataTransfer.files));
                  }}
                >
                  <strong>
                    {busy === 'upload' ? '上传中… ' + progress + '%' : '选择音频或拖入文件'}
                  </strong>
                  <span>MP3 / WAV / M4A / MP4 / FLAC 等</span>
                  {busy === 'upload' && <progress value={progress} max={100} />}
                </div>
                {pendingFiles.length > 0 && (
                  <div className="pending-list">
                    {pendingFiles.map((asset) => (
                      <div className="pending-file" key={asset.id}>
                        <div>
                          <strong title={asset.name}>{asset.name}</strong>
                          <span>{bytes(asset.bytes)}</span>
                          <input
                            aria-label={asset.name + '的标题'}
                            disabled={lock}
                            placeholder="独立标题（可选）"
                            value={asset.title}
                            onChange={(e) =>
                              setPendingFiles((old) =>
                                old.map((a) =>
                                  a.id === asset.id ? { ...a, title: e.target.value } : a,
                                ),
                              )
                            }
                          />
                        </div>
                        <button
                          disabled={lock}
                          className="text-button"
                          aria-label="从待提交列表移除"
                          onClick={() =>
                            setPendingFiles((old) => old.filter((a) => a.id !== asset.id))
                          }
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
            <details className="preset-section">
              <summary>预设</summary>
              <label className="field">
                载入预设
                <select
                  disabled={lock || taskRunning}
                  aria-label="载入预设"
                  value=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    try {
                      const settings = formSchema.parse(presets[e.target.value]);
                      if (editor) setEditor((old) => (old ? { ...old, settings } : old));
                      else setBatchSettings(settings);
                    } catch (error) {
                      inform(String(error), true);
                    }
                  }}
                >
                  <option value="">选择已保存预设</option>
                  {Object.keys(presets).map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                覆盖已有预设
                <select
                  disabled={lock || !Object.keys(presets).length}
                  aria-label="覆盖已有预设"
                  value={presets[presetName] ? presetName : ''}
                  onChange={(e) => setPresetName(e.target.value)}
                >
                  <option value="">新预设</option>
                  {Object.keys(presets).map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="preset-save">
                <input
                  aria-label="预设名称"
                  disabled={lock}
                  value={presetName}
                  placeholder="新预设名称"
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <button
                  className="button small"
                  disabled={lock || Boolean(formError)}
                  onClick={() => void savePreset()}
                >
                  保存
                </button>
              </div>
            </details>
            <SettingsPanel
              key={editor?.jobId ?? 'batch'}
              settings={form}
              patch={patch}
              tab={tab}
              setTab={setTab}
              models={models}
              backend={backend}
              onTranslationBackend={(value) => {
                selectTranslationBackend(value);
                patch({ translateBackend: value });
              }}
              onTranslationLanguage={(value: TranslationLanguage) => {
                setTranslateLang(value);
                patch({ translateLanguage: value });
              }}
              translationBackends={translateBackends}
              busy={lock || taskRunning}
              onModel={(kind, id) => void modelAction(kind, id)}
              onRefresh={() => {
                void refreshBackend();
                void refreshTranslateBackends();
              }}
              titleInput={titleInput}
              backgroundInput={backgroundInput}
            />
          </div>
          <div className="actions-bar">
            {formError && (
              <p className="inline-error" role="alert">
                {formError}（预览保留上次有效参数）
              </p>
            )}
            {editor ? (
              <>
                {editing?.props && (
                  <button
                    className="button full"
                    disabled={lock || !editable}
                    onClick={openCaption}
                  >
                    校对字幕 · {editor.lines.length} 段
                  </button>
                )}
                {captionError && (
                  <p className="inline-error">字幕有无效内容或时间，请校对后保存。</p>
                )}
                {asrChanged && (
                  <p className="help warning">
                    {missingCaptions
                      ? '转录参数已改变，请重新转录生成字幕。'
                      : '转录参数已改变，请重新转录；不能直接渲染旧字幕。'}
                  </p>
                )}
                {asrRestorePending && (
                  <p className="help warning">
                    转录参数已改回但尚未保存；点「保存修改」后任务才会按原参数处理。
                  </p>
                )}
                {missingCaptions && (
                  <p className="help">任务还没有字幕；重新转录会一并保存当前编辑区设置。</p>
                )}
                {missingCaptions && asrProblem && <p className="inline-error">{asrProblem}</p>}
                <div className="action-row">
                  <button
                    className="button"
                    disabled={
                      lock ||
                      !connected ||
                      !editable ||
                      !dirty ||
                      Boolean(formError || captionError)
                    }
                    onClick={() => void saveTask()}
                  >
                    保存修改
                  </button>
                  <button
                    className="button primary"
                    disabled={missingCaptions ? retranscribeDisabled : renderDisabled}
                    onClick={() => void saveTask(true, missingCaptions)}
                  >
                    {busy === 'save' ? '处理中…' : renderLabel}
                  </button>
                </div>
                {!missingCaptions && (
                  <details className="rerun-options">
                    <summary>重新转录</summary>
                    <p className="help">
                      会按当前编辑区的设置保存并重新生成字幕；仅调整画面或校对文字无需重新转录。
                    </p>
                    {asrProblem && <p className="inline-error">{asrProblem}</p>}
                    <button
                      className="button full"
                      disabled={retranscribeDisabled}
                      onClick={() => void saveTask(true, true)}
                    >
                      重新转录此任务
                    </button>
                  </details>
                )}
              </>
            ) : (
              <>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={form.review}
                    onChange={(e) => patch({ review: e.target.checked })}
                  />
                  转录后先校对
                </label>
                <label
                  className="checkbox"
                  title="渲染完成后按「设置 → 翻译」的目标语言与后端生成译文字幕，列入本任务的调度并受任务并发限制"
                >
                  <input
                    type="checkbox"
                    aria-label="渲染后翻译"
                    checked={form.translateAfterRender}
                    onChange={(e) => patch({ translateAfterRender: e.target.checked })}
                  />
                  渲染后翻译
                </label>
                {asrProblem && (
                  <p className="help warning">
                    {asrProblem}
                    <button className="text-button" onClick={() => setTab('asr')}>
                      查看转录设置
                    </button>
                  </p>
                )}
                <button
                  className="button primary full"
                  disabled={
                    lock || !connected || !pendingFiles.length || Boolean(formError || asrProblem)
                  }
                  onClick={() => void submit()}
                >
                  {busy === 'submit'
                    ? '提交中…'
                    : (form.review ? '开始转录' : '开始制作') +
                      (pendingFiles.length ? ' · ' + pendingFiles.length + ' 个音频' : '')}
                </button>
              </>
            )}
          </div>
        </aside>
        <div className="main-column">
          <section className="panel preview-panel">
            <div className="panel-header">
              <div>
                <h2>预览</h2>
                <span className="preview-kind">
                  {editor
                    ? '任务已保存字幕'
                    : selected?.props
                      ? '任务保存版本'
                      : '样式示例 · 非转录结果'}
                </span>
              </div>
              <button
                className="button small"
                disabled={!connected || studioBusy || Boolean(formError || captionError)}
                onClick={() => void openStudio()}
              >
                {studioBusy ? '启动中…' : 'Remotion 工作台'}
              </button>
            </div>
            <VideoPreview
              inputProps={previewProps}
              translationUrl={
                translationPreviewUrl(selected)
                  ? translationReadUrl(
                      translationPreviewUrl(selected)!,
                      selected?.translation?.createdAt,
                    )
                  : undefined
              }
            />
            <div className="preview-meta">
              <span className="format-badge">
                {previewProps.width} × {previewProps.height} · {previewProps.fps} fps
                {selected?.props ? ' · ' + (previewProps.durationMs / 1000).toFixed(1) + ' 秒' : ''}
              </span>
              {studioUrl && (
                <a className="text-button" href={studioUrl} target="_blank" rel="noreferrer">
                  打开工作台 ↗
                </a>
              )}
              <span>
                {editor
                  ? '字幕始终取已保存版本；保存并渲染后生成新文件，旧成片保留。'
                  : selected?.props
                    ? selected.name
                    : '修改设置可实时预览。'}
              </span>
            </div>
          </section>
          <section className="panel queue-panel">
            <div className="panel-header">
              <div>
                <h2>任务</h2>
                <span className="muted">
                  {jobs.length} 个 · {activeCount} 处理中 · {reviewCount} 待处理
                </span>
              </div>
              <input
                className="queue-search"
                aria-label="搜索任务"
                placeholder="搜索音频或标题"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="queue-filters" role="tablist" aria-label="任务筛选">
              {(
                [
                  ['all', '全部'],
                  ['active', '处理中'],
                  ['review', '待校对 / 渲染'],
                  ['done', '已完成'],
                  ['error', '失败 / 取消'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={filter === key}
                  className={filter === key ? 'selected' : ''}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="batch-bar">
              <div className="batch-bar-head">
                <label
                  className="batch-bar-select-all"
                  title={
                    selectableVisibleIds.length
                      ? `全选 / 取消全选当前列表的 ${selectableVisibleIds.length} 个可选任务`
                      : '当前列表没有可选任务'
                  }
                >
                  <input
                    type="checkbox"
                    aria-label="全选当前列表可选任务"
                    checked={selectAllChecked}
                    disabled={lock || !selectableVisibleIds.length}
                    ref={(element) => {
                      if (element) element.indeterminate = selectAllIndeterminate;
                    }}
                    onChange={toggleSelectAll}
                  />
                </label>
                <span className="batch-bar-title">批量操作</span>
                <select
                  className="batch-bar-scene"
                  aria-label="批量场景"
                  value={batchScene}
                  disabled={lock}
                  onChange={(event) => setBatchScene(event.target.value as BatchScene)}
                >
                  <option value="schedule">任务调度</option>
                  <option value="translate">翻译</option>
                  <option value="merge">合并视频</option>
                  <option value="captions">合并字幕</option>
                </select>
                <span className="muted">{sceneHint[batchScene]}</span>
                <div className="batch-bar-actions">
                  <button
                    className="text-button"
                    disabled={lock || !selectionCount}
                    onClick={clearSelection}
                  >
                    清空选择
                  </button>
                  {batchScene === 'schedule' && (
                    <>
                      <button
                        className="button small"
                        disabled={lock || !connected}
                        onClick={() => void batchJobAction('cancel', true)}
                      >
                        取消所有任务
                      </button>
                      <button
                        className="button small"
                        disabled={lock || !connected}
                        onClick={() => void batchJobAction('start', true)}
                      >
                        开始所有任务
                      </button>
                      <button
                        className="button small"
                        disabled={lock || !connected || !scheduleSelection.length}
                        onClick={() => void batchJobAction('cancel', false)}
                      >
                        取消选中任务
                      </button>
                      <button
                        className="button small"
                        disabled={lock || !connected || !scheduleSelection.length}
                        onClick={() => void batchJobAction('start', false)}
                      >
                        开始选中任务
                      </button>
                      <button
                        className="button small danger"
                        disabled={lock || !connected || !scheduleSelection.length}
                        onClick={() => void batchJobAction('delete', false)}
                      >
                        删除选中任务
                      </button>
                    </>
                  )}
                  {batchScene === 'translate' && (
                    <button
                      className="button small primary"
                      disabled={
                        lock || !connected || !selectedTranslateJobs.some((j) => j.props?.lines.length)
                      }
                      onClick={() => setBatchTranslateOpen(true)}
                    >
                      批量翻译 {selectedTranslateJobs.filter((j) => j.props?.lines.length).length} 个任务
                    </button>
                  )}
                  {batchScene === 'merge' && (
                    <>
                      <button
                        className="button small"
                        disabled={lock || !connected || mergeJobs.length < 2}
                        title={mergeJobs.length < 2 ? '至少选中两个已生成的视频' : '按正则分组批量创建合并任务'}
                        onClick={() => setGroupMergeOpen(true)}
                      >
                        {busy === 'merge-groups' ? '分组合并中…' : '分组合并选中视频'}
                      </button>
                      <button
                        className="button small primary"
                        disabled={lock || !connected || mergeJobs.length < 2}
                        title={mergeJobs.length < 2 ? '至少选中两个已生成的视频' : '按当前顺序快速合并'}
                        onClick={() => void mergeSelected()}
                      >
                        {busy === 'merge' ? '合并中…' : `合并 ${mergeJobs.length} 个视频`}
                      </button>
                    </>
                  )}
                  {batchScene === 'captions' && (
                    <>
                      <button
                        className="button small"
                        disabled={lock || !connected || captionJobs.length < 2}
                        title={
                          captionJobs.length < 2
                            ? '至少选中两个有字幕的任务'
                            : '按正则分组批量创建合并字幕'
                        }
                        onClick={() => setCaptionGroupMergeOpen(true)}
                      >
                        {busy === 'caption-merge-groups'
                          ? '分组合并中…'
                          : '分组合并选中字幕'}
                      </button>
                      <button
                        className="button small primary"
                        disabled={lock || !connected || captionJobs.length < 2}
                        title={
                          captionJobs.length < 2
                            ? '至少选中两个有字幕的任务'
                            : '按当前顺序追加文本并偏移时间轴'
                        }
                        onClick={() => void mergeCaptionsSelected()}
                      >
                        {busy === 'caption-merge'
                          ? '合并中…'
                          : `合并 ${captionJobs.length} 份字幕`}
                      </button>
                    </>
                  )}
                </div>
              </div>
              <OperationProgress
                busy={barProgress}
                operation={activeOperation}
                fallback="正在合并…"
              />
              {(batchScene === 'captions' || batchScene === 'merge') && (
                <div className="batch-bar-options">
                  {batchScene === 'merge' && (
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        aria-label="同时合并字幕"
                        checked={mergeWithCaptions}
                        disabled={lock}
                        onChange={(event) => setMergeWithCaptions(event.target.checked)}
                      />
                      同时合并字幕
                    </label>
                  )}
                  {(batchScene === 'captions' || mergeWithCaptions) && (
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        aria-label="合并后翻译字幕"
                        checked={translateMerged}
                        disabled={lock}
                        onChange={(event) => setTranslateMerged(event.target.checked)}
                      />
                      合并后翻译字幕
                    </label>
                  )}
                  {translateMerged && (batchScene === 'captions' || mergeWithCaptions) && (
                    <>
                      <select
                        className="batch-bar-scene"
                        aria-label="合并字幕目标语言"
                        value={translateLang}
                        disabled={lock}
                        onChange={(event) => setTranslateLang(event.target.value)}
                      >
                        {translationLanguages.map((item) => (
                          <option key={item.code} value={item.code}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                      <select
                        className="batch-bar-scene"
                        aria-label="合并字幕翻译后端"
                        value={translateBackend}
                        disabled={lock}
                        onChange={(event) =>
                          selectTranslationBackend(event.target.value as TranslationBackend)
                        }
                      >
                        {translationBackends.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.short}
                          </option>
                        ))}
                      </select>
                      <span className="muted">合并完成后按所选语言与后端再生成一份译文字幕。</span>
                    </>
                  )}
                </div>
              )}
              {batchScene === 'schedule' && scheduleSelection.length > 0 && (
                <div className="batch-selection">
                  已选中 {scheduleSelection.length} 个任务，可用「开始选中任务」「取消选中任务」「删除选中任务」批量处理。
                </div>
              )}
              {batchScene === 'translate' && selectedTranslateJobs.length > 0 && (
                <ol className="merge-selection">
                  {selectedTranslateJobs.map((job) => (
                    <li key={job.id}>
                      <span
                        className="merge-item-name"
                        title={job.props?.lines.length ? '' : '还没有字幕'}
                      >
                        {job.name}
                        {job.props?.lines.length ? ` · ${job.props.lines.length} 段` : ' · 无字幕'}
                      </span>
                      <button
                        className="text-button danger"
                        aria-label={'移除 ' + job.name}
                        disabled={lock}
                        onClick={() => toggleSceneJob(job.id)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {batchScene === 'merge' && mergeJobs.length > 0 && (
                <ol className="merge-selection">
                  {mergeJobs.map((job, index) => (
                    <li key={job.id}>
                      <span className="merge-order">{index + 1}</span>
                      <span className="merge-item-name" title={job.title || job.name}>
                        {videoFileName(job)}
                      </span>
                      <button
                        className="text-button"
                        aria-label={'上移 ' + job.name}
                        disabled={lock || index === 0}
                        onClick={() => moveMerge(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        className="text-button"
                        aria-label={'下移 ' + job.name}
                        disabled={lock || index === mergeJobs.length - 1}
                        onClick={() => moveMerge(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        className="text-button danger"
                        aria-label={'移除 ' + job.name}
                        disabled={lock}
                        onClick={() => toggleSceneJob(job.id)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {batchScene === 'captions' && captionJobs.length > 0 && (
                <ol className="merge-selection">
                  {captionJobs.map((job, index) => (
                    <li key={job.id}>
                      <span className="merge-order">{index + 1}</span>
                      <span className="merge-item-name" title={job.title || job.name}>
                        {job.name} · {job.props?.lines.length} 段
                      </span>
                      <button
                        className="text-button"
                        aria-label={'上移字幕 ' + job.name}
                        disabled={lock || index === 0}
                        onClick={() => moveCaption(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        className="text-button"
                        aria-label={'下移字幕 ' + job.name}
                        disabled={lock || index === captionJobs.length - 1}
                        onClick={() => moveCaption(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        className="text-button danger"
                        aria-label={'移除字幕 ' + job.name}
                        disabled={lock}
                        onClick={() => toggleSceneJob(job.id)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {merges.length > 0 && (
                <div className="merge-results">
                  <span className="merge-results-label">合并成片</span>
                  <button
                    className="button small danger merge-results-cleanup"
                    disabled={lock || !connected}
                    title={`只删除全部 ${videoCleanup.count} 个合成视频，任务与其它类别产物不受影响`}
                    onClick={() => void deleteAllProducts('video')}
                  >
                    {busy === videoCleanup.busy
                      ? '删除中…'
                      : `一键删除合成视频 · ${videoCleanup.count}`}
                  </button>
                  {merges.slice(0, 6).map((record) => (
                    <div className="merge-result" key={record.id}>
                      <a
                        className="button small merge-result-name"
                        href={record.output}
                        download={record.name}
                        title={
                          '下载 ' +
                          record.name +
                          ' · ' +
                          record.sources.map((source) => source.title || source.name).join(' → ')
                        }
                        onClick={(event) => void saveFile(event, record.output, record.name)}
                      >
                        {record.name}
                      </a>
                      <span
                        className="merge-result-meta"
                        title={record.sources
                          .map((source) => source.title || source.name)
                          .join(' → ')}
                      >
                        {record.sources.length} 段 · {formatDuration(record.durationMs)} ·{' '}
                        {bytes(record.bytes ?? null)}
                      </span>
                      <details className="merge-result-sources">
                        <summary>视频列表</summary>
                        <ol className="merge-selection">
                          {record.sources.map((source, index) => (
                            <li key={source.id + ':' + index}>
                              <span className="merge-order">{index + 1}</span>
                              <span className="merge-item-name" title={source.title || source.name}>
                                {source.title || source.name}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </details>
                      <button
                        className="text-button"
                        aria-label={'生成合并字幕 ' + record.name}
                        disabled={lock || record.sources.length < 2}
                        title="按该成片的段顺序与实测时长生成对应字幕"
                        onClick={() => void captionsForMerge(record)}
                      >
                        {busy === 'caption-for-merge' ? '生成中…' : '生成合并字幕'}
                      </button>
                      <button
                        className="text-button danger"
                        aria-label={'删除合并成片 ' + record.name}
                        disabled={lock}
                        onClick={() => void deleteMerge(record)}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                  {merges.length > 6 && (
                    <span className="muted">… 另有 {merges.length - 6} 个</span>
                  )}
                </div>
              )}
              {captionMerges.length > 0 && (
                <div className="merge-results">
                  <span className="merge-results-label">合并字幕</span>
                  <button
                    className="button small danger merge-results-cleanup"
                    disabled={lock || !connected}
                    title={`只删除全部 ${captionsCleanup.count} 份合成字幕（含关联译文），任务与合成视频不受影响`}
                    onClick={() => void deleteAllProducts('captions')}
                  >
                    {busy === captionsCleanup.busy
                      ? '删除中…'
                      : `一键删除合成字幕 · ${captionsCleanup.count}`}
                  </button>
                  {captionMerges.slice(0, 6).map((record) => {
                    const video = record.mergeId ? mergeById.get(record.mergeId) : undefined;
                    return (
                    <div className="merge-result" key={record.id}>
                      <a
                        className="button small merge-result-name"
                        href={record.output}
                        download={record.name}
                        title={'下载 ' + record.name}
                        onClick={(event) => void saveFile(event, record.output, record.name)}
                      >
                        {record.name}
                      </a>
                      {record.translation && (
                        <a
                          className="text-button"
                          href={record.translation.url}
                          download
                          title={
                            '下载' + translationLanguageLabel(record.translation.language) + '合并字幕'
                          }
                          onClick={(event) =>
                            void saveFile(
                              event,
                              record.translation!.url,
                              fileNameFromUrl(record.translation!.url),
                            )
                          }
                        >
                          SRT({record.translation.language})
                        </a>
                      )}
                      {video && (
                        <a
                          className="text-button"
                          href={video.output}
                          download={video.name}
                          title={'该字幕服务的合并成片：' + video.name}
                          onClick={(event) => void saveFile(event, video.output, video.name)}
                        >
                          对应成片
                        </a>
                      )}
                      <span
                        className="merge-result-meta"
                        title={record.sources
                          .map((source) => source.title || source.name)
                          .join(' → ')}
                      >
                        {record.sources.length} 份 · {record.lines} 段 ·{' '}
                        {formatDuration(record.durationMs)}
                      </span>
                      <details className="merge-result-sources">
                        <summary>字幕列表</summary>
                        <ol className="merge-selection">
                          {record.sources.map((source, index) => (
                            <li key={source.id + ':' + index}>
                              <span className="merge-order">{index + 1}</span>
                              <span className="merge-item-name" title={source.title || source.name}>
                                {source.title || source.name}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </details>
                      <button
                        className="text-button"
                        aria-label={'翻译合并字幕 ' + record.name}
                        disabled={lock || !connected}
                        title="读取这份合并字幕，逐段保持合并时间轴生成译文字幕"
                        onClick={() => setTranslateCaptionMergeId(record.id)}
                      >
                        {record.translation ? '重新翻译' : '翻译'}
                      </button>
                      <button
                        className="text-button danger"
                        aria-label={'删除合并字幕 ' + record.name}
                        disabled={lock}
                        onClick={() => void deleteCaptionMerge(record)}
                      >
                        删除
                      </button>
                    </div>
                    );
                  })}
                  {captionMerges.length > 6 && (
                    <span className="muted">… 另有 {captionMerges.length - 6} 个</span>
                  )}
                </div>
              )}
              {translatedMerges.length > 0 && (
                <div className="merge-results">
                  <span className="merge-results-label">翻译合成字幕</span>
                  <button
                    className="button small danger merge-results-cleanup"
                    disabled={lock || !connected}
                    title={`只删除全部 ${translationsCleanup.count} 份翻译合成字幕，合成字幕本身与合成视频不受影响`}
                    onClick={() => void deleteAllProducts('translations')}
                  >
                    {busy === translationsCleanup.busy
                      ? '删除中…'
                      : `一键删除翻译合成字幕 · ${translationsCleanup.count}`}
                  </button>
                  {translatedMerges.slice(0, 6).map((record) => (
                    <a
                      key={record.id}
                      className="button small download merge-result-name"
                      href={record.translation!.url}
                      download
                      title={'下载 ' + fileNameFromUrl(record.translation!.url)}
                      onClick={(event) =>
                        void saveFile(
                          event,
                          record.translation!.url,
                          fileNameFromUrl(record.translation!.url),
                        )
                      }
                    >
                      {fileNameFromUrl(record.translation!.url)}
                    </a>
                  ))}
                  {translatedMerges.length > 6 && (
                    <span className="muted">… 另有 {translatedMerges.length - 6} 个</span>
                  )}
                </div>
              )}
            </div>
            <div className="job-list">
              {visibleJobs.length === 0 ? (
                <div className="empty-state">
                  {jobs.length ? '没有符合条件的任务。' : '上传音频并提交后，任务会显示在这里。'}
                </div>
              ) : (
                visibleJobs.map((job) => (
                  <article
                    key={job.id}
                    data-job-id={job.id}
                    className={'job' + (selectedId === job.id ? ' focused' : '')}
                  >
                    <div className="job-info">
                      <div className="job-title-row">
                        <label
                          className={
                            'merge-check' +
                            (isJobSelectable(job, batchScene) ? '' : ' disabled')
                          }
                          title={
                            batchScene === 'merge'
                              ? job.output
                                ? '选中用于按顺序合并'
                                : '该任务还没有成片'
                              : batchScene === 'translate' || batchScene === 'captions'
                                ? job.props?.lines.length
                                  ? batchScene === 'captions'
                                    ? '选中用于按顺序合并字幕'
                                    : '选中用于批量翻译'
                                  : '该任务还没有字幕'
                                : '选中用于批量任务调度'
                          }
                        >
                          <input
                            type="checkbox"
                            aria-label={
                              (batchScene === 'merge'
                                ? '选择视频 '
                                : batchScene === 'captions'
                                  ? '选择字幕 '
                                  : '选择任务 ') + job.name
                            }
                            checked={
                              batchScene === 'merge'
                                ? mergeOrder.has(job.id)
                                : batchScene === 'captions'
                                  ? captionOrder.has(job.id)
                                  : sceneSelection.includes(job.id)
                            }
                            disabled={lock || !isJobSelectable(job, batchScene)}
                            onChange={() => toggleSceneJob(job.id)}
                          />
                          {batchScene === 'merge' && mergeOrder.get(job.id) && (
                            <span className="merge-order">{mergeOrder.get(job.id)}</span>
                          )}
                          {batchScene === 'captions' && captionOrder.get(job.id) && (
                            <span className="merge-order">{captionOrder.get(job.id)}</span>
                          )}
                        </label>
                        <button
                          disabled={lock}
                          className="job-name"
                          onClick={() => openJob(job)}
                          title={job.name}
                        >
                          {job.name}
                        </button>
                        <button
                          className="job-detail-button"
                          aria-label={'查看任务配置详情 ' + job.name}
                          title="查看任务配置详情"
                          onClick={() => setDetailJobId(job.id)}
                        >
                          <svg
                            width={14}
                            height={14}
                            viewBox="0 0 24 24"
                            fill="none"
                            aria-hidden="true"
                          >
                            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
                            <path
                              d="M12 11v6"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                            />
                            <circle cx="12" cy="7.5" r="1.25" fill="currentColor" />
                          </svg>
                        </button>
                      </div>
                      <div className="job-details">
                        <span>{job.title || '无标题'}</span>
                        <span title={job.props ? '出片分辨率 / 帧率' : job.stage}>
                          {job.props
                            ? `${job.props.width} × ${job.props.height} / ${job.props.fps}fps`
                            : job.stage}
                        </span>
                      </div>
                      <div className="job-info-row job-facts">
                        <span className="job-info-label">基础</span>
                        <span title={'任务创建时间（本地时间）：' + createdAtLabel(job.createdAt)}>
                          创建 <b>{createdAtLabel(job.createdAt, true)}</b>
                        </span>
                        <span title="音频时长（归一化后的音频）；效率比值 = 音频时长 / 机器耗时，RTF = 机器耗时 / 音频时长">
                          音频 <b>{formatDurationCompact(job.props?.durationMs)}</b>
                        </span>
                        <span title={job.modelUsed ? '实际使用的模型' : '提交时选择的模型'}>
                          模型 <b>{job.modelUsed ?? job.settings.modelId}</b>
                        </span>
                      </div>
                      <div className="job-info-row job-costs">
                        <span className="job-info-label">耗时</span>
                        <span title={durationTooltip(job, job.transcriptionMs, '转录耗时')}>
                          转录 <b>{formatDurationCompact(job.transcriptionMs)}</b>
                        </span>
                        <span title={durationTooltip(job, job.renderMs, '渲染耗时')}>
                          渲染 <b>{formatDurationCompact(job.renderMs)}</b>
                        </span>
                        <span title={durationTooltip(job, job.translationMs, '翻译耗时')}>
                          翻译 <b>{formatDurationCompact(job.translationMs)}</b>
                        </span>
                        <span
                          title={
                            '转录 + 渲染 + 翻译的机器处理时间，不含排队和人工校对 · ' +
                            durationTooltip(job, totalDurationMs(job), '总耗时')
                          }
                        >
                          总 <b>{formatDurationCompact(totalDurationMs(job))}</b>
                          {efficiencyRatio(job.props?.durationMs, totalDurationMs(job)) !==
                            undefined && (
                            <em className="job-efficiency">
                              {formatEfficiencyRatio(
                                efficiencyRatio(job.props?.durationMs, totalDurationMs(job)),
                              )}
                            </em>
                          )}
                        </span>
                      </div>
                      <div className="job-file">
                        <span className="job-file-label">视频文件</span>
                        {job.output ? (
                          <a
                            className="job-file-name"
                            href={job.output}
                            download={videoFileName(job)}
                            title={'实际产物：' + videoFileName(job)}
                            onClick={(event) => {
                              if (job.output)
                                void saveFile(event, job.output, videoFileName(job));
                            }}
                          >
                            {videoFileName(job)}
                          </a>
                        ) : (
                          <span
                            className="job-file-name pending"
                            title={'预定产物：' + videoFileName(job)}
                          >
                            {videoFileName(job)}
                          </span>
                        )}
                        {!job.output && <span className="job-file-tag">待生成</span>}
                        {job.outputStale && <span className="job-file-tag">旧版</span>}
                      </div>
                      {(job.notice || job.error) && (
                        <details className={job.error ? 'job-error-details' : 'job-message'}>
                          <summary>{job.error ? '查看失败原因' : '处理提示'}</summary>
                          <p>{job.error ?? job.notice}</p>
                        </details>
                      )}
                    </div>
                    <div className="job-state">
                      <span className={'status status-' + job.status}>{jobLabels[job.status]}</span>
                      {isRunning(job) && (
                        <div className="job-progress">
                          <progress max={100} value={job.progress} />
                          <small>{job.progress}%</small>
                        </div>
                      )}
                      {canSetReview(job) && (
                        <label className="job-review" title="转录完成后是否等待人工校对">
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label="需校对"
                            checked={job.settings.review}
                            disabled={lock}
                            onChange={(e) => void setJobReview(job, e.target.checked)}
                          />
                          需校对
                        </label>
                      )}
                      {canSetTranslation(job) && (
                        <label
                          className="job-review"
                          title={
                            '渲染完成后按任务设置生成' +
                            translationLanguageLabel(job.settings.translateLanguage) +
                            '译文字幕（' +
                            job.settings.translateBackend +
                            '）'
                          }
                        >
                          <input
                            type="checkbox"
                            role="switch"
                            aria-label="需翻译"
                            checked={job.settings.translateAfterRender}
                            disabled={lock}
                            onChange={(e) => void setJobTranslation(job, e.target.checked)}
                          />
                          需翻译
                        </label>
                      )}
                    </div>
                    <div className="job-actions">
                      <div className="job-action-group" role="group" aria-label="任务操作">
                        {canEditJob(job) ? (
                          <button
                            disabled={lock}
                            className="button small"
                            onClick={() => openJob(job, job.status === 'awaiting-review')}
                          >
                            {job.status === 'awaiting-review' ? '校对' : '编辑'}
                          </button>
                        ) : (
                          <button
                            disabled={lock}
                            className="button small"
                            onClick={() => void jobAction(job, 'cancel')}
                          >
                            取消
                          </button>
                        )}
                        {['error', 'cancelled'].includes(job.status) && (
                          <button
                            disabled={lock}
                            className="button small"
                            onClick={() => void jobAction(job, 'retry')}
                          >
                            重试
                          </button>
                        )}
                        {job.props?.lines.length ? (
                          <button
                            className="button small"
                            disabled={lock}
                            aria-label={'翻译字幕 ' + job.name}
                            onClick={() => setTranslateJobId(job.id)}
                          >
                            翻译
                          </button>
                        ) : null}
                        <button
                          disabled={lock}
                          className="button small danger"
                          aria-label={'删除任务 ' + job.name}
                          onClick={() => void deleteJob(job)}
                        >
                          删除
                        </button>
                      </div>
                      {(job.output || job.srt || job.translation) && (
                        <div className="job-download-group" role="group" aria-label="下载产物">
                          {job.output && (
                            <a
                              className="button small download"
                              href={job.output}
                              download={videoFileName(job)}
                              title={'下载为 ' + videoFileName(job)}
                              onClick={(event) => {
                                if (job.output)
                                  void saveFile(event, job.output, videoFileName(job));
                              }}
                            >
                              {job.outputStale ? '旧版 MP4' : 'MP4'}
                            </a>
                          )}
                          {job.srt && (
                            <a
                              className="button small download"
                              href={job.srt}
                              download
                              title={'下载为 ' + fileNameFromUrl(job.srt)}
                              onClick={(event) => {
                                if (job.srt)
                                  void saveFile(event, job.srt, fileNameFromUrl(job.srt));
                              }}
                            >
                              SRT
                            </a>
                          )}
                          {job.translation && (
                            <a
                              className="button small download"
                              href={job.translation.url}
                              download
                              title={'下载' + translationLanguageLabel(job.translation.language) + '字幕'}
                              onClick={(event) =>
                                void saveFile(
                                  event,
                                  job.translation!.url,
                                  fileNameFromUrl(job.translation!.url),
                                )
                              }
                            >
                              SRT({job.translation.language})
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>
        </div>
      </main>
      <input
        ref={audioInput}
        className="hidden"
        type="file"
        multiple
        accept=".mp3,.wav,.m4a,.mp4,.aac,.flac,.ogg,.opus,.webm"
        onChange={(e) => {
          void upload(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <input
        ref={titleInput}
        aria-label="标题图片文件"
        className="hidden"
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        onChange={(e) => {
          void upload(Array.from(e.target.files ?? []), 'title');
          e.target.value = '';
        }}
      />
      <input
        ref={backgroundInput}
        aria-label="背景图片文件"
        className="hidden"
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        onChange={(e) => {
          void upload(Array.from(e.target.files ?? []), 'background');
          e.target.value = '';
        }}
      />
      {notice && (
        <div
          className={
            'notification' + (notice.error ? ' error' : '') + (dialogOpen ? ' with-dialog' : '')
          }
          role={notice.error ? 'alert' : 'status'}
        >
          <span>{notice.text}</span>
          <button aria-label="关闭提示" onClick={() => setNotice(null)}>
            关闭
          </button>
        </div>
      )}
      {!dialogOpen && (
        <button
          className={'button primary quick-translate-fab' + (notice ? ' with-notice' : '')}
          aria-label="快捷翻译"
          title="快捷翻译：输入文本或上传文档"
          onClick={() => setQuickTranslateOpen(true)}
        >
          快捷翻译
        </button>
      )}
      {captionDialogOpen && captionForm && editing?.props && (
        <CaptionEditor
          name={editing.name}
          durationMs={editing.props.durationMs}
          tab={captionTab}
          onTab={setCaptionTab}
          forms={captionForms}
          setForms={updateCaptionForms}
          drafts={captionDrafts}
          saved={captionSaved}
          translationAvailable={translationAvailable}
          translationLoadError={translationLoadError}
          previewProps={captionPreviewProps}
          translationPreviewLines={activeTranslationDraft?.lines ?? translationSaved}
          busy={lock}
          error={captionError}
          serverError={notice?.error ? notice.text : ''}
          renderDisabled={renderDisabled}
          onStage={stageDraft}
          onDiscard={discardCaptionForm}
          onCancel={finishEditing}
          onSave={(which) => void saveCurrentTab(which)}
          onRender={() => void renderBothTabs()}
          onRestore={(which) => void restoreOriginal(which)}
          hasOriginal={Boolean(editing.sourceCaptions)}
        />
      )}
      {detailJob && <JobDetailDialog job={detailJob} onClose={() => setDetailJobId(null)} />}
      {(translateTarget || translateTargetMerge || batchTranslateOpen) && (
        <TranslateDialog
          name={translateTarget?.name ?? translateTargetMerge?.name ?? ''}
          segments={translateTarget?.props?.lines.length ?? translateTargetMerge?.lines ?? 0}
          captionMerge={Boolean(translateTargetMerge)}
          count={
            batchTranslateOpen && !translateTargetMerge
              ? selectedTranslateJobs.filter((j) => j.props?.lines.length).length
              : undefined
          }
          language={translateLang}
          onLanguage={setTranslateLang}
          backend={translateBackend}
          onBackend={selectTranslationBackend}
          backends={translateBackends}
          busy={lock}
          operation={activeOperation}
          error={notice?.error ? notice.text : ''}
          onSubmit={() =>
            void (batchTranslateOpen && !translateTargetMerge
              ? translateSelectedJobs()
              : translateTargetMerge
                ? translateCaptionMerge(translateTargetMerge)
                : translateJob(translateTarget!))
          }
          onClose={() => {
            setTranslateJobId(null);
            setTranslateCaptionMergeId(null);
            setBatchTranslateOpen(false);
          }}
        />
      )}
      {quickTranslateOpen && (
        <QuickTranslateDialog
          language={translateLang}
          onLanguage={setTranslateLang}
          backend={translateBackend}
          onBackend={selectTranslationBackend}
          backends={translateBackends}
          busy={quickBusy}
          error={notice?.error ? notice.text : ''}
          resultText={quickResultText}
          resultFile={quickResultFile}
          onSubmitText={(text) => void submitQuickText(text)}
          onSubmitFile={(file) => void submitQuickFile(file)}
          onDownload={(url, name) => void downloadQuickFile(url, name)}
          onClose={() => setQuickTranslateOpen(false)}
        />
      )}
      {groupMergeOpen && (
        <GroupMergeDialog
          videos={groupVideos}
          busy={lock}
          operation={activeOperation}
          error={notice?.error ? notice.text : ''}
          onSubmit={(groups) => void createGroupMerges(groups)}
          onClose={() => setGroupMergeOpen(false)}
        />
      )}
      {captionGroupMergeOpen && (
        <GroupMergeDialog
          mode="caption"
          videos={groupCaptions}
          busy={lock}
          operation={activeOperation}
          error={notice?.error ? notice.text : ''}
          onSubmit={(groups) => void createCaptionGroupMerges(groups)}
          onClose={() => setCaptionGroupMergeOpen(false)}
        />
      )}
    </div>
  );
}
