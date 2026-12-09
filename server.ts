import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import httpProxy from 'http-proxy';
import { createServer as createViteServer } from 'vite';

const PORT = 3000;
const PYTHON_PORT = Number(process.env.PYTHON_PORT || 8765);
const PYTHON_TARGET = `http://127.0.0.1:${PYTHON_PORT}`;
const IS_PROD = process.env.NODE_ENV === 'production';

let pythonProc: ChildProcess | null = null;
let shuttingDown = false;

function resolvePythonExecutable(): string {
  const venvPython = path.resolve(process.cwd(), '.venv', 'bin', 'python');
  if (fs.existsSync(venvPython)) {
    return venvPython;
  }
  return 'python3';
}

function hasRequiredPythonDeps(pythonBin: string): boolean {
  try {
    execFileSync(pythonBin, ['-c', 'import fastapi, uvicorn, websockets'], {
      cwd: process.cwd(),
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

async function ensurePythonEnvironment(): Promise<string> {
  const currentBin = resolvePythonExecutable();
  if (hasRequiredPythonDeps(currentBin)) {
    return currentBin;
  }

  const venvDir = path.resolve(process.cwd(), '.venv');
  const venvPython = path.join(venvDir, 'bin', 'python');
  const venvPip = path.join(venvDir, 'bin', 'pip');

  console.log('[server] Bootstrapping Python virtual environment for FastAPI...');
  if (!fs.existsSync(venvPython)) {
    execFileSync('python3', ['-m', 'venv', '--without-pip', venvDir], {
      cwd: process.cwd(),
      stdio: 'inherit',
    });
  }

  if (!fs.existsSync(venvPip)) {
    const res = await fetch('https://bootstrap.pypa.io/get-pip.py');
    if (!res.ok) {
      throw new Error(`Failed to fetch get-pip.py (${res.status})`);
    }
    const script = await res.text();
    execFileSync(venvPython, ['-', '--quiet'], {
      cwd: process.cwd(),
      input: script,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
  }

  execFileSync(venvPip, ['install', '--quiet', '-r', 'requirements.txt'], {
    cwd: process.cwd(),
    stdio: 'inherit',
  });

  return venvPython;
}

function startPythonBackend(pythonBin: string): void {
  if (shuttingDown) return;
  pythonProc = spawn(
    pythonBin,
    ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', String(PYTHON_PORT)],
    {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    }
  );

  pythonProc.stdout?.on('data', (chunk) => {
    process.stdout.write(`[python] ${chunk}`);
  });
  pythonProc.stderr?.on('data', (chunk) => {
    process.stderr.write(`[python] ${chunk}`);
  });

  pythonProc.on('exit', (code, signal) => {
    pythonProc = null;
    if (!shuttingDown) {
      console.error(`[python] exited (code=${code}, signal=${signal}); restarting in 1s...`);
      setTimeout(() => startPythonBackend(pythonBin), 1000);
    }
  });
}

async function waitForPythonReady(timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${PYTHON_TARGET}/api/health`);
      if (res.ok) return;
    } catch {
      // keep polling until uvicorn binds
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  console.warn('[server] Python backend health check timed out; proxy will retry on requests.');
}

async function bootstrap(): Promise<void> {
  const pythonBin = await ensurePythonEnvironment();
  startPythonBackend(pythonBin);
  await waitForPythonReady();

  const app = express();
  const proxy = httpProxy.createProxyServer({
    target: PYTHON_TARGET,
    ws: true,
    changeOrigin: true,
  });

  proxy.on('error', (err, _req, resOrSocket) => {
    console.error('[proxy] error:', err.message);
    if (resOrSocket && 'writeHead' in resOrSocket) {
      if (!resOrSocket.headersSent) {
        resOrSocket.writeHead(502, { 'Content-Type': 'application/json' });
        resOrSocket.end(JSON.stringify({ error: 'Backend simulation unavailable' }));
      }
    } else if (resOrSocket && 'destroy' in resOrSocket) {
      resOrSocket.destroy();
    }
  });

  // Proxy REST health/API endpoints to FastAPI
  app.use('/api', (req, res) => {
    req.url = req.originalUrl;
    proxy.web(req, res);
  });

  if (IS_PROD) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const httpServer = http.createServer(app);

  // Forward /ws WebSocket upgrades directly to FastAPI
  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url && req.url.startsWith('/ws')) {
      proxy.ws(req, socket, head);
    } else {
      socket.destroy();
    }
  });

  const cleanup = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (pythonProc) {
      pythonProc.kill('SIGTERM');
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[server] Creature Sandbox listening on http://0.0.0.0:${PORT} (FastAPI proxy -> ${PYTHON_TARGET})`);
  });
}

bootstrap().catch((err) => {
  console.error('[server] fatal startup error:', err);
  process.exit(1);
});
