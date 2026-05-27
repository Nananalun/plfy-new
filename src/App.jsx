import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AlertCircle,
  CheckCircle2,
  FolderPlus,
  ImageIcon,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Save,
  Settings,
  Trash2,
  XCircle
} from "lucide-react";
import "./styles.css";

const api =
  window.batchApi ||
  {
    selectFolders: async () => [],
    createJobs: async () => ({ jobs: [], state: mockState }),
    startJob: async () => mockState,
    pauseJob: async () => mockState,
    cancelJob: async () => mockState,
    retryJob: async () => mockState,
    deleteJob: async () => mockState,
    updateSettings: async () => mockState,
    getState: async () => mockState,
    imageUrl: async () => "",
    onState: () => () => {}
  };

const mockState = {
  settings: {
    hasApiKey: false,
    hasCpaApiKey: false,
    model: "gpt-image-2",
    concurrency: 2,
    outputFormat: "png",
    outputFolderName: "translated",
    size: "auto",
    recursive: true,
    autoRestart: true,
    maxAttempts: 6,
    prompt:
      "Translate all readable text in the input image into Simplified Chinese. Preserve the original layout, style, colors, composition, and image quality. Only change the text content.",
    cpaEndpoint: ""
  },
  jobs: []
};

const statusText = {
  queued: "等待",
  running: "运行中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
  canceled: "已取消",
  processing: "处理中",
  retry_wait: "等待重试"
};

const statusIcon = {
  queued: Loader2,
  running: Loader2,
  paused: Pause,
  completed: CheckCircle2,
  failed: AlertCircle,
  canceled: XCircle,
  processing: Loader2,
  retry_wait: RefreshCw
};

function App() {
  const [state, setState] = useState({ settings: {}, jobs: [] });
  const [selectedJobId, setSelectedJobId] = useState("");
  const [selectedFolders, setSelectedFolders] = useState([]);
  const [draft, setDraft] = useState({});
  const [imageUrls, setImageUrls] = useState({});
  const selectedJob = useMemo(
    () => state.jobs.find((job) => job.id === selectedJobId) || state.jobs[0],
    [selectedJobId, state.jobs]
  );

  useEffect(() => {
    api.getState().then((nextState) => {
      setState(nextState);
      setDraft(toDraft(nextState.settings));
      setSelectedJobId((current) => current || nextState.jobs[0]?.id || "");
    });
    return api.onState((nextState) => {
      setState(nextState);
      setSelectedJobId((current) => current || nextState.jobs[0]?.id || "");
    });
  }, []);

  useEffect(() => {
    if (!selectedJob) return;
    let canceled = false;
    const paths = selectedJob.files
      .flatMap((file) => [file.sourcePath, file.outputPath])
      .filter(Boolean)
      .filter((filePath) => !imageUrls[filePath]);

    Promise.all(paths.map(async (filePath) => [filePath, await api.imageUrl(filePath)])).then((entries) => {
      if (canceled || entries.length === 0) return;
      setImageUrls((current) => ({ ...current, ...Object.fromEntries(entries) }));
    });

    return () => {
      canceled = true;
    };
  }, [selectedJob, imageUrls]);

  async function selectFolders() {
    const folders = await api.selectFolders();
    if (folders.length > 0) setSelectedFolders(folders);
  }

  async function saveSettings() {
    const nextState = await api.updateSettings(fromDraft(draft));
    setState(nextState);
  }

  async function createJobs() {
    if (selectedFolders.length === 0) return;
    const result = await api.createJobs({ folders: selectedFolders, settings: fromDraft(draft) });
    setState(result.state);
    setSelectedJobId(result.jobs[0] || "");
    setSelectedFolders([]);
  }

  const totals = state.jobs.reduce(
    (acc, job) => {
      acc.total += job.total || 0;
      acc.completed += job.completed || 0;
      acc.active += job.active || 0;
      return acc;
    },
    { total: 0, completed: 0, active: 0 }
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div>
            <h1>GPT Image Batch</h1>
            <p>{state.settings.hasApiKey ? "API Key 已就绪" : "需要填写 OpenAI API Key"}</p>
          </div>
          <div className="live-count">
            <span>{totals.active}</span>
            <small>运行</small>
          </div>
        </div>

        <section className="panel create-panel">
          <div className="panel-title">
            <FolderPlus size={18} />
            <span>批量创建</span>
          </div>
          <div className="folder-box">
            {selectedFolders.length === 0 ? (
              <span>还没有选择文件夹</span>
            ) : (
              selectedFolders.map((folder) => <strong key={folder}>{folder}</strong>)
            )}
          </div>
          <div className="button-row">
            <button className="secondary" onClick={selectFolders}>
              <FolderPlus size={16} />
              选择文件夹
            </button>
            <button onClick={createJobs} disabled={selectedFolders.length === 0}>
              <Play size={16} />
              创建并运行
            </button>
          </div>
        </section>

        <section className="panel settings-panel">
          <div className="panel-title">
            <Settings size={18} />
            <span>设置</span>
          </div>
          <label>
            OpenAI API Key
            <input
              type="password"
              placeholder={state.settings.hasApiKey ? "已保存，留空则不修改" : "sk-..."}
              value={draft.apiKey || ""}
              onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
            />
          </label>
          <div className="grid-two">
            <label>
              模型
              <input
                value={draft.model || ""}
                onChange={(event) => setDraft({ ...draft, model: event.target.value })}
              />
            </label>
            <label>
              并发 Job
              <input
                type="number"
                min="1"
                max="8"
                value={draft.concurrency || 1}
                onChange={(event) => setDraft({ ...draft, concurrency: event.target.value })}
              />
            </label>
          </div>
          <div className="grid-two">
            <label>
              输出格式
              <select
                value={draft.outputFormat || "png"}
                onChange={(event) => setDraft({ ...draft, outputFormat: event.target.value })}
              >
                <option value="png">png</option>
                <option value="jpeg">jpeg</option>
                <option value="webp">webp</option>
              </select>
            </label>
            <label>
              输出文件夹
              <input
                value={draft.outputFolderName || "translated"}
                onChange={(event) => setDraft({ ...draft, outputFolderName: event.target.value })}
              />
            </label>
          </div>
          <div className="grid-two">
            <label>
              尺寸
              <select value={draft.size || "auto"} onChange={(event) => setDraft({ ...draft, size: event.target.value })}>
                <option value="auto">auto</option>
                <option value="1024x1024">1024x1024</option>
                <option value="1536x1024">1536x1024</option>
                <option value="1024x1536">1024x1536</option>
              </select>
            </label>
          </div>
            <label>
              CPA 上游地址
              <input
              placeholder="可选，如 http://localhost:8317 或 http://localhost:8317/v1"
              value={draft.cpaEndpoint || ""}
              onChange={(event) => setDraft({ ...draft, cpaEndpoint: event.target.value })}
            />
          </label>
          <label>
            CPA Key
            <input
              type="password"
              placeholder={state.settings.hasCpaApiKey ? "已保存，留空则不修改" : "可选；CPA 未启用鉴权可留空"}
              value={draft.cpaApiKey || ""}
              onChange={(event) => setDraft({ ...draft, cpaApiKey: event.target.value })}
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={Boolean(draft.recursive)}
              onChange={(event) => setDraft({ ...draft, recursive: event.target.checked })}
            />
            扫描子文件夹
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={Boolean(draft.autoRestart)}
              onChange={(event) => setDraft({ ...draft, autoRestart: event.target.checked })}
            />
            临时错误自动重试
          </label>
          <label>
            单图最多尝试次数
            <input
              type="number"
              min="0"
              max="50"
              value={draft.maxAttempts ?? 6}
              onChange={(event) => setDraft({ ...draft, maxAttempts: event.target.value })}
            />
          </label>
          <label>
            图生图提示词
            <textarea
              rows="5"
              value={draft.prompt || ""}
              onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
            />
          </label>
          <button className="secondary wide" onClick={saveSettings}>
            <Save size={16} />
            保存设置
          </button>
        </section>
      </aside>

      <main className="workspace">
        <header className="summary-strip">
          <SummaryItem label="Jobs" value={state.jobs.length} />
          <SummaryItem label="图片总数" value={totals.total} />
          <SummaryItem label="已完成" value={totals.completed} />
          <SummaryItem label="队列并发" value={state.settings.concurrency || 1} />
        </header>

        <div className="content-grid">
          <section className="job-list">
            <div className="section-heading">Jobs</div>
            {state.jobs.length === 0 ? (
              <EmptyState />
            ) : (
              state.jobs.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  selected={selectedJob?.id === job.id}
                  onSelect={() => setSelectedJobId(job.id)}
                  onStart={() => api.startJob(job.id)}
                  onPause={() => api.pauseJob(job.id)}
                  onRetry={() => api.retryJob(job.id)}
                  onCancel={() => api.cancelJob(job.id)}
                  onDelete={() => api.deleteJob(job.id)}
                />
              ))
            )}
          </section>

          <section className="preview-area">
            {selectedJob ? (
              <JobDetail job={selectedJob} imageUrls={imageUrls} />
            ) : (
              <EmptyState />
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

function SummaryItem({ label, value }) {
  return (
    <div className="summary-item">
      <span>{value}</span>
      <small>{label}</small>
    </div>
  );
}

function JobRow({ job, selected, onSelect, onStart, onPause, onRetry, onCancel, onDelete }) {
  const progress = job.total ? Math.round((job.completed / job.total) * 100) : 100;
  const StatusIcon = statusIcon[job.status] || Loader2;

  return (
    <article className={`job-row ${selected ? "selected" : ""}`} onClick={onSelect}>
      <div className="job-row-top">
        <div>
          <h2>{job.name}</h2>
          <p>{job.folder}</p>
        </div>
        <span className={`status-pill ${job.status}`}>
          <StatusIcon size={14} />
          {statusText[job.status] || job.status}
        </span>
      </div>
      <div className="progress-track">
        <div style={{ width: `${progress}%` }} />
      </div>
      <div className="job-meta">
        <span>
          {job.completed}/{job.total}
        </span>
        <span>{progress}%</span>
      </div>
      <div className="icon-actions" onClick={(event) => event.stopPropagation()}>
        <button title="开始" onClick={onStart}>
          <Play size={15} />
        </button>
        <button title="暂停" onClick={onPause}>
          <Pause size={15} />
        </button>
        <button title="重试" onClick={onRetry}>
          <RefreshCw size={15} />
        </button>
        <button title="取消" onClick={onCancel}>
          <XCircle size={15} />
        </button>
        <button title="删除" onClick={onDelete}>
          <Trash2 size={15} />
        </button>
      </div>
    </article>
  );
}

function JobDetail({ job, imageUrls }) {
  const [visibleLimit, setVisibleLimit] = useState(240);
  const visibleFiles = job.files.slice(0, visibleLimit);

  useEffect(() => {
    setVisibleLimit(240);
  }, [job.id]);

  return (
    <>
      <div className="detail-header">
        <div>
          <h2>{job.name}</h2>
          <p>{job.completed} 张完成，{job.total - job.completed} 张待处理</p>
        </div>
        <span className={`status-pill ${job.status}`}>{statusText[job.status] || job.status}</span>
      </div>
      <div className="image-grid">
        {visibleFiles.map((file) => (
          <ImageTile key={file.id} file={file} imageUrls={imageUrls} />
        ))}
      </div>
      {visibleFiles.length < job.files.length && (
        <button className="secondary load-more" onClick={() => setVisibleLimit((current) => current + 240)}>
          显示更多图片
        </button>
      )}
    </>
  );
}

function ImageTile({ file, imageUrls }) {
  const sourceUrl = imageUrls[file.sourcePath];
  const outputUrl = file.status === "completed" ? imageUrls[file.outputPath] : "";

  return (
    <article className="image-tile">
      <div className="thumb-pair">
        <Thumb src={sourceUrl} label="原图" />
        <Thumb src={outputUrl} label="译图" />
      </div>
      <div className="tile-footer">
        <div>
          <strong>{file.fileName}</strong>
          <span>{statusText[file.status] || file.status}</span>
        </div>
        {file.status === "retry_wait" && <small>第 {file.attempts} 次尝试后等待重试</small>}
        {file.error && <small className="error">{file.error}</small>}
      </div>
    </article>
  );
}

function Thumb({ src, label }) {
  return (
    <div className="thumb">
      {src ? (
        <img src={src} alt={label} loading="lazy" />
      ) : (
        <div className="thumb-empty">
          <ImageIcon size={22} />
          <span>{label}</span>
        </div>
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="empty-state">
      <ImageIcon size={30} />
      <span>选择一个或多个文件夹后会在这里看到任务和图片预览</span>
    </div>
  );
}

function toDraft(settings = {}) {
  return {
    ...settings,
    apiKey: "",
    cpaApiKey: ""
  };
}

function fromDraft(draft) {
  return {
    ...draft,
    concurrency: Number(draft.concurrency) || 1,
    maxAttempts: Number(draft.maxAttempts ?? 6)
  };
}

createRoot(document.getElementById("root")).render(<App />);
