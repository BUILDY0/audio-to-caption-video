import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { VideoPreview } from './VideoPreview';
import { SettingsPanel } from './SettingsPanel';
import { CaptionEditor } from './CaptionEditor';
import { TranslateDialog } from './TranslateDialog';
import {
  defaultForm,
  demoProps,
  formSchema,
  videoPropsSchema,
  captionSchema,
  type FormSettings,
  type Caption,
} from '../src/schema';
import {
  isTranslationBackend,
  translationBackends,
  translationLanguageLabel,
  type TranslationBackend,
  type TranslationBackendStatus,
} from '../src/translation-languages';
import type { Asset } from '../server/assets';
import type { Job } from '../server/batch';
import type { MergeRecord } from '../server/merge';
import { api, uploadFiles } from './api';
import { loadNameMap, mappedTitle, stemName } from './name-map';
import { canSaveAs, fileNameFromUrl, saveAs } from './save-file';
import {
  jobLabels,
  isRunning,
  canEditJob,
  canSetReview,
  matchesJobFilter,
  draftSignature,
  hasAsrChanges,
  transcriptionProblem,
  localUrl,
  captionProblem,
  bytes,
  formatDuration,
  totalDurationMs,
  durationTooltip,
  presetImageUrls,
  videoFileName,
  createdAtLabel,
  type Model,
  type Backend,
  type SettingsTab,
  type JobFilter,
} from './ui-state';
type PendingAsset = Asset & { title: string };
type Editor = { jobId: string; settings: FormSettings; lines: Caption[]; baseline: string };
type CaptionDraft = { jobId: string; lines: Caption[] };
type Notice = { text: string; error: boolean };
export function App() {
  const [batchSettings, setBatchSettings] = useState<FormSettings>(defaultForm);
  const [pendingFiles, setPendingFiles] = useState<PendingAsset[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]),
    [merges, setMerges] = useState<MergeRecord[]>([]),
    [mergeSelection, setMergeSelection] = useState<string[]>([]),
    [models, setModels] = useState<Model[]>([]),
    [backend, setBackend] = useState<Backend>();
  const [editor, setEditor] = useState<Editor | null>(null),
    [selectedId, setSelectedId] = useState<string>();
  const [tab, setTab] = useState<SettingsTab>('video'),
    [filter, setFilter] = useState<JobFilter>('all'),
    [search, setSearch] = useState('');
  const [connected, setConnected] = useState(false),
    [busy, setBusy] = useState<string | null>(null),
    [progress, setProgress] = useState(0),
    [drag, setDrag] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null),
    [studioBusy, setStudioBusy] = useState(false),
    [studioUrl, setStudioUrl] = useState('');
  const [translateJobId, setTranslateJobId] = useState<string | null>(null),
    [translateLang, setTranslateLang] = useState('zh');
  const [translateBackend, setTranslateBackend] = useState<TranslationBackend>(() => {
    try {
      const saved = localStorage.getItem('acv-translate-backend');
      return saved && isTranslationBackend(saved) ? saved : 'deepl';
    } catch {
      return 'deepl';
    }
  });
  const [translateBackends, setTranslateBackends] = useState<TranslationBackendStatus[]>([]);
  // captionForm 是弹窗编辑区的数据（打开时从已保存字幕复制）；captionDraft 只在「暂存并预览」后产生。
  const [captionForm, setCaptionForm] = useState<Caption[] | null>(null),
    [captionDraft, setCaptionDraft] = useState<CaptionDraft | null>(null),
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
  const lastValid = useRef<FormSettings>(defaultForm);
  const form = editor?.settings ?? batchSettings;
  const selected = jobs.find((job) => job.id === selectedId),
    editing = jobs.find((job) => job.id === editor?.jobId),
    translateTarget = jobs.find((job) => job.id === translateJobId);
  const parsedForm = formSchema.safeParse(form);
  const formError = parsedForm.success
    ? ''
    : parsedForm.error.issues.map((issue) => issue.message).join('；');
  const dirty = Boolean(
    editor && (!parsedForm.success || draftSignature(form, editor.lines) !== editor.baseline),
  );
  const asrChanged = Boolean(editing && hasAsrChanges(editing, form));
  const asrProblem = transcriptionProblem(form, models, backend);
  const activeDraft = captionDraft?.jobId === editor?.jobId ? captionDraft : null;
  const captionDialogOpen = Boolean(captionForm && editor && editing?.props);
  // 编辑区相对草稿（或已保存字幕）是否有未暂存的修改。
  const captionChanged = Boolean(
    captionForm &&
    JSON.stringify(captionForm) !==
      JSON.stringify(activeDraft?.lines ?? editing?.props?.lines ?? []),
  );
  const captionError =
    captionForm && editing?.props ? captionProblem(captionForm, editing.props.durationMs) : '';
  const lock = Boolean(busy);
  const editable = Boolean(editing && canEditJob(editing));
  const renderDisabled =
    lock ||
    !connected ||
    !editable ||
    !editing?.props ||
    asrChanged ||
    Boolean(formError || captionError);
  const inform = (text: string, error = false) => setNotice({ text, error });
  const patch = (value: Partial<FormSettings>) => {
    if (editor)
      setEditor((old) => (old ? { ...old, settings: { ...old.settings, ...value } } : old));
    else setBatchSettings((old) => ({ ...old, ...value }));
  };
  const patchCaption = (lines: Caption[]) => setCaptionForm(lines);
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
      const result = await api<{ backends: TranslationBackendStatus[] }>('/api/translate/backends');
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
        setConnected(true);
      } catch {
        setConnected(false);
      }
    };
    source.onerror = () => setConnected(false);
    const interval = setInterval(() => void refreshModels(), 5000);
    return () => {
      source.close();
      clearInterval(interval);
    };
  }, []);
  useEffect(() => {
    if (!dirty && !captionDraft) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, captionDraft]);
  const previewProps = useMemo(() => {
    const source = selected?.props ?? demoProps;
    const raw = editor?.settings ?? (selected?.props ? selected.settings : batchSettings);
    const validated = formSchema.safeParse(raw);
    if (validated.success) lastValid.current = validated.data;
    const settings = validated.success ? validated.data : lastValid.current;
    // 工作台预览始终使用任务已保存的字幕，校对草稿只作用于弹窗内预览。
    const lines = source.lines.filter((line) => captionSchema.safeParse(line).success);
    return videoPropsSchema.parse({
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
      (line) => captionSchema.safeParse(line).success,
    );
    return videoPropsSchema.parse({ ...previewProps, lines });
  }, [previewProps, activeDraft, editing]);
  function canLeave() {
    return !lock && (!dirty || window.confirm('当前任务有未保存修改。放弃草稿并切换吗？'));
  }
  function newBatch() {
    if (!canLeave()) return;
    setEditor(null);
    setSelectedId(undefined);
    setCaptionForm(null);
    setCaptionDraft(null);
    setNotice(null);
  }
  function openCaption() {
    if (!editor || !editing?.props || lock) return;
    // 每次打开都读取已保存字幕，而不是上次未保存的草稿。
    setCaptionDraft(null);
    setCaptionForm(editing.props.lines.map((line) => ({ ...line })));
  }
  function openJob(job: Job, caption = false) {
    if (job.id === editor?.jobId) {
      if (caption) openCaption();
      return;
    }
    if (!canLeave()) return;
    setCaptionForm(null);
    setCaptionDraft(null);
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
    if (caption && job.props) setCaptionForm(lines.map((line) => ({ ...line })));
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
          (batchSettings.review ? '，转录完成后在队列中校对。' : '。'),
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
    }
  }
  async function saveTask(render = false, retranscribe = false, captionOverride?: Caption[]) {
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
        settings: formSchema.parse(editor.settings),
        lines: editing.props ? (captionOverride ?? editor.lines) : undefined,
        render,
        retranscribe,
      });
      setJobs((old) => old.map((job) => (job.id === updated.id ? updated : job)));
      const settings = formSchema.parse({ ...updated.settings, title: updated.title });
      const lines = updated.props?.lines.map((line) => ({ ...line })) ?? [];
      if (retranscribe || !updated.props) {
        setEditor(null);
        setCaptionForm(null);
      } else {
        setEditor({
          jobId: updated.id,
          settings,
          lines,
          baseline: draftSignature(settings, lines),
        });
        if (captionForm) setCaptionForm(lines.map((line) => ({ ...line })));
      }
      setCaptionDraft(null);
      inform(
        render
          ? retranscribe
            ? '已提交重新转录。'
            : '已提交渲染，保留当前任务预览和设置；旧成片不会覆盖。'
          : captionForm
            ? '草稿已保存为任务字幕，工作台预览与后续渲染都会使用这份字幕。'
            : '修改已保存；点击渲染生成新成片。',
      );
    } catch (error) {
      inform(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(null);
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
        `已用 ${label} 生成${translationLanguageLabel(result.language)}字幕，可在任务行下载；原字幕与成片不变。`,
      );
      setTranslateJobId(null);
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
      setCaptionForm(null);
      setCaptionDraft(null);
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
        setCaptionForm(null);
        setCaptionDraft(null);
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
  function toggleMerge(id: string) {
    setMergeSelection((old) =>
      old.includes(id) ? old.filter((item) => item !== id) : [...old, id].slice(0, 10),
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
      const { merge } = await api<{ merge: MergeRecord }>('/api/merges', {
        ids: mergeJobs.map((job) => job.id),
      });
      setMerges((old) => [merge, ...old.filter((item) => item.id !== merge.id)]);
      setMergeSelection([]);
      inform(
        `已按勾选顺序合并 ${merge.sources.length} 个视频（${formatDuration(merge.durationMs)}），可在「合并成片」中下载；原视频不变。`,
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
  async function restoreOriginal() {
    if (!captionForm || !editor || !editing?.sourceCaptions || lock) return;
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
  function stageDraft() {
    if (!captionForm || !editor || !editing?.props || lock || captionError) return;
    setCaptionDraft({ jobId: editor.jobId, lines: captionForm.map((line) => ({ ...line })) });
    inform('草稿已暂存，右侧预览已更新；点击「保存字幕」后才会写入任务。');
  }
  function finishEditing() {
    if (lock) return;
    if (activeDraft && !window.confirm('有草稿没有保存，仍要退出校对吗？未保存的草稿将被丢弃。'))
      return;
    setCaptionForm(null);
    setCaptionDraft(null);
  }
  // Selection is an ordered list: the order of picks is the play order.
  const mergeJobs = mergeSelection
    .map((id) => jobs.find((job) => job.id === id))
    .filter((job): job is Job => Boolean(job?.output));
  const mergeOrder = new Map(mergeJobs.map((job, index) => [job.id, index + 1]));
  const visibleJobs = [...jobs]
    .reverse()
    .filter(
      (job) =>
        matchesJobFilter(job, filter) &&
        (!search.trim() ||
          (job.name + ' ' + job.title).toLowerCase().includes(search.trim().toLowerCase())),
    );
  const activeCount = jobs.filter(isRunning).length,
    reviewCount = jobs.filter((job) => matchesJobFilter(job, 'review')).length;
  const taskRunning = Boolean(editing && isRunning(editing));
  const renderLabel = taskRunning
    ? '正在处理…'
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
              translationBackend={translateBackend}
              onTranslationBackend={selectTranslationBackend}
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
                  <p className="help warning">转录参数已改变，请重新转录；不能直接渲染旧字幕。</p>
                )}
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
                    disabled={renderDisabled}
                    onClick={() => void saveTask(true)}
                  >
                    {busy === 'save' ? '处理中…' : renderLabel}
                  </button>
                </div>
                <details className="rerun-options">
                  <summary>重新转录</summary>
                  <p className="help">会重新生成字幕；仅调整画面或校对文字无需重新转录。</p>
                  {asrProblem && <p className="inline-error">{asrProblem}</p>}
                  <button
                    className="button full"
                    disabled={lock || !connected || !editable || Boolean(formError || asrProblem)}
                    onClick={() => void saveTask(true, true)}
                  >
                    重新转录此任务
                  </button>
                </details>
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
            <VideoPreview inputProps={previewProps} />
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
            <div className="merge-bar">
              <div className="merge-bar-head">
                <span className="merge-bar-title">合并视频</span>
                <span className="muted">勾选已生成的视频，按序号顺序无损拼接（不重编码）</span>
                <div className="merge-bar-actions">
                  <button
                    className="text-button"
                    disabled={lock || !mergeSelection.length}
                    onClick={() => setMergeSelection([])}
                  >
                    清空选择
                  </button>
                  <button
                    className="button small primary"
                    disabled={lock || !connected || mergeJobs.length < 2}
                    title={mergeJobs.length < 2 ? '至少勾选两个已生成的视频' : '按当前顺序快速合并'}
                    onClick={() => void mergeSelected()}
                  >
                    {busy === 'merge' ? '合并中…' : `合并 ${mergeJobs.length} 个视频`}
                  </button>
                </div>
              </div>
              {mergeJobs.length > 0 && (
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
                        onClick={() => toggleMerge(job.id)}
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
                  {merges.slice(0, 3).map((record) => (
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
                  {merges.length > 3 && (
                    <span className="muted">… 另有 {merges.length - 3} 个</span>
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
                          className={'merge-check' + (job.output ? '' : ' disabled')}
                          title={job.output ? '勾选用于按顺序合并' : '该任务还没有成片'}
                        >
                          <input
                            type="checkbox"
                            aria-label={'选择视频 ' + job.name}
                            checked={mergeOrder.has(job.id)}
                            disabled={!job.output || lock}
                            onChange={() => toggleMerge(job.id)}
                          />
                          {mergeOrder.get(job.id) && (
                            <span className="merge-order">{mergeOrder.get(job.id)}</span>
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
                      </div>
                      <div className="job-details">
                        <span>{job.title || '无标题'}</span>
                        <span>
                          {job.props
                            ? job.props.width +
                              ' × ' +
                              job.props.height +
                              ' / ' +
                              job.props.fps +
                              'fps'
                            : (job.backendUsed ?? job.settings.modelId)}
                        </span>
                      </div>
                      <div className="job-meta">
                        <span title="任务创建时间（本地时间）">
                          创建 <b>{createdAtLabel(job.createdAt)}</b>
                        </span>
                        <span title="音频时长（归一化后的音频）；效率比值 = 音频时长 / 机器耗时，RTF = 机器耗时 / 音频时长">
                          时长 <b>{formatDuration(job.props?.durationMs)}</b>
                        </span>
                        <span title={job.modelUsed ? '实际使用的模型' : '提交时选择的模型'}>
                          模型 <b>{job.modelUsed ?? job.settings.modelId}</b>
                        </span>
                        <span title={durationTooltip(job, job.transcriptionMs, '转录耗时')}>
                          转录 <b>{formatDuration(job.transcriptionMs)}</b>
                        </span>
                        <span title={durationTooltip(job, job.renderMs, '渲染耗时')}>
                          渲染 <b>{formatDuration(job.renderMs)}</b>
                        </span>
                        <span
                          title={
                            '转录 + 渲染的机器处理时间，不含排队和人工校对 · ' +
                            durationTooltip(job, totalDurationMs(job), '总耗时')
                          }
                        >
                          总耗时 <b>{formatDuration(totalDurationMs(job))}</b>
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
                    </div>
                    <div className="job-actions">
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
                      {job.output && (
                        <a
                          className="button small"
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
                      {job.props?.lines.length ? (
                        <button
                          className="text-button"
                          disabled={lock}
                          aria-label={'翻译字幕 ' + job.name}
                          onClick={() => setTranslateJobId(job.id)}
                        >
                          翻译
                        </button>
                      ) : null}
                      {job.srt && (
                        <a
                          className="text-button"
                          href={job.srt}
                          download
                          onClick={(event) => {
                            if (job.srt)
                              void saveFile(event, job.srt, fileNameFromUrl(job.srt));
                          }}
                        >
                          SRT
                        </a>
                      )}
                      {job.translations?.map((item) => {
                        const short =
                          translationBackends.find((b) => b.id === item.backend)?.short ?? '';
                        return (
                          <a
                            key={(item.backend ?? 'deepl') + ':' + item.language}
                            className="text-button"
                            href={item.url}
                            download
                            title={
                              '下载' + translationLanguageLabel(item.language) + '字幕' +
                              (short ? '（' + short + '）' : '')
                            }
                            onClick={(event) =>
                              void saveFile(event, item.url, fileNameFromUrl(item.url))
                            }
                          >
                            {translationLanguageLabel(item.language)} SRT{short ? ' · ' + short : ''}
                          </a>
                        );
                      })}
                      <button
                        disabled={lock}
                        className="text-button danger"
                        aria-label={'删除任务 ' + job.name}
                        onClick={() => void deleteJob(job)}
                      >
                        删除
                      </button>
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
            'notification' +
            (notice.error ? ' error' : '') +
            (captionDialogOpen || translateTarget ? ' with-dialog' : '')
          }
          role={notice.error ? 'alert' : 'status'}
        >
          <span>{notice.text}</span>
          <button aria-label="关闭提示" onClick={() => setNotice(null)}>
            关闭
          </button>
        </div>
      )}
      {captionDialogOpen && captionForm && editing?.props && (
        <CaptionEditor
          name={editing.name}
          durationMs={editing.props.durationMs}
          lines={captionForm}
          setLines={patchCaption}
          previewProps={captionPreviewProps}
          hasDraft={Boolean(activeDraft)}
          formChanged={captionChanged}
          busy={lock}
          error={captionError}
          serverError={notice?.error ? notice.text : ''}
          renderDisabled={renderDisabled}
          onStage={stageDraft}
          onCancel={finishEditing}
          onSave={() => void saveTask(false, false, activeDraft?.lines)}
          onRender={() => void saveTask(true, false, activeDraft?.lines)}
          onRestore={() => void restoreOriginal()}
          hasOriginal={Boolean(editing.sourceCaptions)}
        />
      )}
      {translateTarget && (
        <TranslateDialog
          name={translateTarget.name}
          segments={translateTarget.props?.lines.length ?? 0}
          language={translateLang}
          onLanguage={setTranslateLang}
          backend={translateBackend}
          onBackend={selectTranslationBackend}
          backends={translateBackends}
          busy={lock}
          error={notice?.error ? notice.text : ''}
          onSubmit={() => void translateJob(translateTarget)}
          onClose={() => setTranslateJobId(null)}
        />
      )}
    </div>
  );
}
