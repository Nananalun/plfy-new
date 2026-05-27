import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp"]);

let mainWindow;
let statePath;
let state = createDefaultState();
let activeCount = 0;
let scheduleTimer = null;
const activeControllers = new Map();

protocol.registerSchemesAsPrivileged([
  {
    scheme: "plfy-image",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

function createDefaultState() {
  return {
    settings: {
      apiKey: "",
      model: "gpt-image-2",
      concurrency: 2,
      outputFormat: "png",
      outputFolderName: "translated",
      size: "auto",
      quality: "auto",
      recursive: true,
      autoRestart: true,
      maxAttempts: 6,
      prompt:
        "Translate all readable text in the input image into Simplified Chinese. Preserve the original layout, style, colors, composition, and image quality. Only change the text content.",
      cpaEndpoint: "",
      cpaApiKey: "",
      requestTimeoutMs: 180000
    },
    jobs: []
  };
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1000,
    minHeight: 680,
    title: "GPT Image Batch",
    backgroundColor: "#f6f5f1",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (isDev) {
    await mainWindow.loadURL("http://127.0.0.1:5173");
  } else {
    await mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

app.whenReady().then(async () => {
  statePath = path.join(app.getPath("userData"), "jobs-state.json");
  await loadState();

  protocol.handle("plfy-image", async (request) => {
    const url = new URL(request.url);
    const filePath = url.searchParams.get("path");
    if (!filePath) return new Response("", { status: 404 });
    return new Response(await fs.readFile(filePath), {
      headers: { "content-type": getMimeType(filePath) }
    });
  });

  registerIpc();
  await createWindow();
  resetInterruptedWork();
  scheduleWork();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", async () => {
  if (BrowserWindow.getAllWindows().length === 0) await createWindow();
});

function registerIpc() {
  ipcMain.handle("folders:select", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "multiSelections"],
      title: "选择要创建 Job 的文件夹"
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle("jobs:create", async (_event, payload) => {
    await updateSettings(payload?.settings ?? {});
    const folders = Array.isArray(payload?.folders) ? payload.folders : [];
    const createdJobs = [];

    for (const folder of folders) {
      const imagePaths = await scanImages(folder, state.settings.recursive, state.settings.outputFolderName);
      const files = imagePaths.map((sourcePath) => ({
        id: randomUUID(),
        sourcePath,
        outputPath: makeOutputPath(folder, sourcePath, state.settings.outputFormat, state.settings.outputFolderName),
        fileName: path.basename(sourcePath),
        status: "queued",
        attempts: 0,
        error: "",
        nextRunAt: 0,
        startedAt: "",
        completedAt: ""
      }));

      const job = {
        id: randomUUID(),
        name: path.basename(folder) || folder,
        folder,
        status: files.length > 0 ? "queued" : "completed",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        prompt: state.settings.prompt,
        outputFormat: state.settings.outputFormat,
        autoRestart: state.settings.autoRestart,
        maxAttempts: state.settings.maxAttempts,
        total: files.length,
        completed: 0,
        failed: 0,
        active: 0,
        files
      };

      refreshJobStats(job);
      state.jobs.unshift(job);
      createdJobs.push(job);
    }

    await persistAndEmit();
    scheduleWork();
    return { jobs: createdJobs.map((job) => job.id), state: publicState() };
  });

  ipcMain.handle("settings:update", async (_event, settings) => {
    await updateSettings(settings ?? {});
    scheduleWork();
    return publicState();
  });

  ipcMain.handle("jobs:start", async (_event, jobId) => {
    const job = findJob(jobId);
    if (!job) return publicState();
    job.status = "running";
    for (const file of job.files) {
      if (["failed", "retry_wait", "processing"].includes(file.status)) {
        file.status = "queued";
        file.nextRunAt = 0;
      }
    }
    refreshJobStats(job);
    await persistAndEmit();
    scheduleWork();
    return publicState();
  });

  ipcMain.handle("jobs:pause", async (_event, jobId) => {
    const job = findJob(jobId);
    if (!job) return publicState();
    job.status = "paused";
    job.updatedAt = new Date().toISOString();
    await persistAndEmit();
    return publicState();
  });

  ipcMain.handle("jobs:cancel", async (_event, jobId) => {
    const job = findJob(jobId);
    if (!job) return publicState();
    job.status = "canceled";
    for (const file of job.files) {
      if (["queued", "retry_wait", "failed"].includes(file.status)) file.status = "canceled";
      const controller = activeControllers.get(file.id);
      if (controller) controller.abort();
    }
    refreshJobStats(job);
    await persistAndEmit();
    return publicState();
  });

  ipcMain.handle("jobs:retry", async (_event, jobId) => {
    const job = findJob(jobId);
    if (!job) return publicState();
    job.status = "running";
    for (const file of job.files) {
      if (file.status !== "completed") {
        file.status = "queued";
        file.nextRunAt = 0;
        file.error = "";
      }
    }
    refreshJobStats(job);
    await persistAndEmit();
    scheduleWork();
    return publicState();
  });

  ipcMain.handle("jobs:delete", async (_event, jobId) => {
    const job = findJob(jobId);
    if (job) {
      for (const file of job.files) {
        const controller = activeControllers.get(file.id);
        if (controller) controller.abort();
      }
    }
    state.jobs = state.jobs.filter((existingJob) => existingJob.id !== jobId);
    await persistAndEmit();
    return publicState();
  });

  ipcMain.handle("jobs:state", () => publicState());

  ipcMain.handle("files:reveal", async (_event, filePath) => {
    if (!filePath) return false;
    shell.showItemInFolder(filePath);
    return true;
  });

  ipcMain.handle("files:image-url", (_event, filePath) => {
    if (!filePath) return "";
    return `plfy-image://image/?path=${encodeURIComponent(filePath)}`;
  });
}

async function updateSettings(partial) {
  const numericConcurrency = Number(partial.concurrency);
  const next = {
    ...state.settings,
    ...partial,
    concurrency: Number.isFinite(numericConcurrency)
      ? Math.max(1, Math.min(8, Math.floor(numericConcurrency)))
      : state.settings.concurrency,
    requestTimeoutMs: Number(partial.requestTimeoutMs) || state.settings.requestTimeoutMs
  };
  next.maxAttempts = normalizeMaxAttempts(partial.maxAttempts ?? state.settings.maxAttempts);

  if (!partial.apiKey && state.settings.apiKey) next.apiKey = state.settings.apiKey;
  if (!partial.cpaApiKey && state.settings.cpaApiKey) next.cpaApiKey = state.settings.cpaApiKey;
  state.settings = next;
  await persistAndEmit();
}

async function scanImages(folder, recursive, outputFolderName = "translated") {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const found = [];

  for (const entry of entries) {
    const fullPath = path.join(folder, entry.name);
    if (entry.isDirectory() && recursive) {
      if (entry.name === outputFolderName) continue;
      found.push(...(await scanImages(fullPath, recursive, outputFolderName)));
      continue;
    }

    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    const baseName = path.basename(entry.name, ext);
    if (imageExtensions.has(ext) && !baseName.endsWith("-translated")) {
      found.push(fullPath);
    }
  }

  return found.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

function resetInterruptedWork() {
  for (const job of state.jobs) {
    if (job.status === "running") job.status = "queued";
    for (const file of job.files) {
      if (["processing", "retry_wait"].includes(file.status)) {
        file.status = "queued";
        file.nextRunAt = 0;
      }
    }
    refreshJobStats(job);
  }
  persistAndEmit();
}

function scheduleWork() {
  if (scheduleTimer) {
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
  }

  let nextWakeAt = 0;
  while (activeCount < state.settings.concurrency) {
    const next = findNextFile();
    if (!next.item) {
      nextWakeAt = next.nextWakeAt;
      break;
    }
    processFile(next.job, next.item);
  }

  if (nextWakeAt) {
    const delay = Math.max(250, Math.min(nextWakeAt - Date.now(), 60000));
    scheduleTimer = setTimeout(scheduleWork, delay);
  }
}

function findNextFile() {
  const now = Date.now();
  let nextWakeAt = 0;

  for (const job of state.jobs.slice().reverse()) {
    if (!["queued", "running"].includes(job.status)) continue;

    const activeInJob = job.files.some((file) => file.status === "processing");
    const nextFile = job.files.find((file) => {
      if (!["queued", "retry_wait"].includes(file.status)) return false;
      if (file.nextRunAt && file.nextRunAt > now) {
        nextWakeAt = nextWakeAt ? Math.min(nextWakeAt, file.nextRunAt) : file.nextRunAt;
        return false;
      }
      return !activeInJob;
    });

    if (nextFile) return { job, item: nextFile, nextWakeAt: 0 };
  }

  return { job: null, item: null, nextWakeAt };
}

async function processFile(job, file) {
  activeCount += 1;
  const controller = new AbortController();
  activeControllers.set(file.id, controller);

  job.status = "running";
  job.updatedAt = new Date().toISOString();
  file.status = "processing";
  file.attempts += 1;
  file.startedAt = new Date().toISOString();
  file.error = "";
  refreshJobStats(job);
  persistAndEmit();

  try {
    await ensureOutputDirectory(file.outputPath);

    if (await exists(file.outputPath)) {
      file.status = "completed";
      file.completedAt = new Date().toISOString();
      return;
    }

    const imageBuffer = await createImageEdit(file.sourcePath, job.prompt || state.settings.prompt, job.outputFormat, controller.signal);
    await fs.writeFile(file.outputPath, imageBuffer);

    file.status = "completed";
    file.completedAt = new Date().toISOString();
  } catch (error) {
    const canceled = controller.signal.aborted || job.status === "canceled";
    const maxAttempts = normalizeMaxAttempts(job.maxAttempts ?? state.settings.maxAttempts);
    const canRetry = shouldRetry(error);
    const reachedLimit = maxAttempts > 0 && file.attempts >= maxAttempts;
    file.error = normalizeError(error);

    if (canceled) {
      file.status = "canceled";
    } else if (job.autoRestart && canRetry && !reachedLimit) {
      file.status = "retry_wait";
      file.nextRunAt = Date.now() + retryDelay(file.attempts);
    } else {
      file.status = "failed";
      if (reachedLimit) file.error = `${file.error}；已达到最多尝试次数 ${maxAttempts}`;
      if (!canRetry) file.error = `${file.error}；该错误不会自动重试`;
    }
  } finally {
    activeControllers.delete(file.id);
    activeCount -= 1;
    refreshJobStats(job);
    settleJobStatus(job);
    await persistAndEmit();
    scheduleWork();
  }
}

async function createImageEdit(sourcePath, prompt, outputFormat, signal) {
  const endpoint = buildImageEditEndpoint(state.settings.cpaEndpoint);
  const apiKey = state.settings.cpaApiKey || state.settings.apiKey || process.env.OPENAI_API_KEY;
  const usingDirectOpenAI = endpoint.startsWith("https://api.openai.com/");
  if (usingDirectOpenAI && !apiKey) {
    throw new Error("Missing OpenAI API key. Set OPENAI_API_KEY or fill it in the app settings.");
  }

  const timeoutController = new AbortController();
  const timeout = setTimeout(() => timeoutController.abort(), state.settings.requestTimeoutMs);
  signal.addEventListener("abort", () => timeoutController.abort(), { once: true });

  try {
    const bytes = await fs.readFile(sourcePath);
    const sourceMetadata = await sharp(bytes).metadata();
    const form = new FormData();
    form.set("model", state.settings.model);
    form.set("prompt", prompt);
    form.set("image", new Blob([bytes], { type: getMimeType(sourcePath) }), path.basename(sourcePath));
    form.set("n", "1");
    form.set("size", chooseRequestSize(sourceMetadata, state.settings.size));
    if (state.settings.quality && state.settings.quality !== "auto") form.set("quality", state.settings.quality);
    if (outputFormat) form.set("output_format", outputFormat);

    const response = await fetch(endpoint, {
      method: "POST",
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      body: form,
      signal: timeoutController.signal
    });

    const data = await response.json().catch(async () => ({ error: { message: await response.text() } }));
    if (!response.ok) {
      throw new RequestError(data?.error?.message || `${endpoint} failed with ${response.status}`, response.status);
    }

    const b64 = data?.data?.[0]?.b64_json;
    if (!b64) throw new Error("OpenAI response did not include image data");
    return resizeToOriginalDimensions(Buffer.from(b64, "base64"), sourceMetadata, outputFormat);
  } finally {
    clearTimeout(timeout);
  }
}

async function resizeToOriginalDimensions(buffer, sourceMetadata, outputFormat) {
  if (!sourceMetadata?.width || !sourceMetadata?.height) return buffer;

  const image = sharp(buffer)
    .resize(sourceMetadata.width, sourceMetadata.height, {
      fit: "fill",
      kernel: sharp.kernel.lanczos3
    })
    .rotate();

  if (outputFormat === "jpeg" || outputFormat === "jpg") {
    return image.jpeg({ quality: 95 }).toBuffer();
  }

  if (outputFormat === "webp") {
    return image.webp({ quality: 95 }).toBuffer();
  }

  return image.png().toBuffer();
}

function chooseRequestSize(sourceMetadata, configuredSize) {
  if (configuredSize && configuredSize !== "auto") return configuredSize;
  if (!sourceMetadata?.width || !sourceMetadata?.height) return "auto";

  const ratio = sourceMetadata.width / sourceMetadata.height;
  if (ratio > 1.2) return "1536x1024";
  if (ratio < 0.84) return "1024x1536";
  return "1024x1024";
}

function buildImageEditEndpoint(baseUrl) {
  const trimmed = baseUrl?.trim();
  if (!trimmed) return "https://api.openai.com/v1/images/edits";

  const normalized = trimmed.replace(/\/+$/, "");
  if (normalized.endsWith("/v1/images/edits")) return normalized;
  if (normalized.endsWith("/images/edits")) return normalized;
  if (normalized.endsWith("/v1")) return `${normalized}/images/edits`;
  return `${normalized}/v1/images/edits`;
}

function settleJobStatus(job) {
  if (job.status === "paused" || job.status === "canceled") return;
  const allCompleted = job.files.length > 0 && job.files.every((file) => file.status === "completed");
  if (allCompleted) {
    job.status = "completed";
    return;
  }

  const anyRunnable = job.files.some((file) => ["queued", "retry_wait", "processing"].includes(file.status));
  if (anyRunnable) {
    job.status = "running";
    return;
  }

  if (job.files.some((file) => file.status === "failed")) {
    job.status = "failed";
  }
}

function refreshJobStats(job) {
  job.total = job.files.length;
  job.completed = job.files.filter((file) => file.status === "completed").length;
  job.failed = job.files.filter((file) => file.status === "failed").length;
  job.active = job.files.filter((file) => file.status === "processing").length;
  job.updatedAt = new Date().toISOString();
}

function publicState() {
  return {
    ...state,
    settings: {
      ...state.settings,
      apiKey: "",
      cpaApiKey: "",
      hasApiKey: Boolean(state.settings.apiKey || process.env.OPENAI_API_KEY),
      hasCpaApiKey: Boolean(state.settings.cpaApiKey)
    }
  };
}

async function loadState() {
  try {
    const loaded = JSON.parse(await fs.readFile(statePath, "utf8"));
    state = {
      ...createDefaultState(),
      ...loaded,
      settings: { ...createDefaultState().settings, ...(loaded.settings || {}) },
      jobs: Array.isArray(loaded.jobs) ? loaded.jobs : []
    };
  } catch {
    state = createDefaultState();
  }
}

async function persistAndEmit() {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, JSON.stringify(state, null, 2), "utf8");
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("jobs:state", publicState());
  }
}

function findJob(jobId) {
  return state.jobs.find((job) => job.id === jobId);
}

function makeOutputPath(jobFolder, sourcePath, outputFormat, outputFolderName = "translated") {
  const parsed = path.parse(sourcePath);
  const ext = `.${outputFormat || parsed.ext.replace(".", "") || "png"}`;
  const relativeDir = path.relative(jobFolder, parsed.dir);
  const safeOutputFolderName = outputFolderName.trim() || "translated";
  return path.join(jobFolder, safeOutputFolderName, relativeDir, `${parsed.name}-translated${ext}`);
}

async function ensureOutputDirectory(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function retryDelay(attempts) {
  return Math.min(60000, 2000 * 2 ** Math.min(attempts - 1, 5));
}

function normalizeMaxAttempts(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 6;
  return Math.max(0, Math.min(50, Math.floor(number)));
}

function shouldRetry(error) {
  if (error?.name === "AbortError") return true;
  if (error instanceof RequestError) {
    return error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500;
  }

  const message = normalizeError(error).toLowerCase();
  if (message.includes("missing openai api key")) return false;
  if (message.includes("did not include image data")) return false;
  return true;
}

function normalizeError(error) {
  if (error?.name === "AbortError") return "Request canceled or timed out";
  return error?.message || String(error);
}

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "RequestError";
    this.status = status;
  }
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}
