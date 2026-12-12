const path = require('node:path');

const root = process.env.NEURO_DVS_ROOT || '/opt/godcrm-neuro-dvs-mcp';
const uvicorn = path.join(root, '.venv', 'bin', 'uvicorn');
const common = {
  cwd: root,
  interpreter: 'none',
  autorestart: true,
  watch: false,
  max_restarts: 10,
  restart_delay: 1000,
  kill_timeout: 5000,
  env: { PYTHONUNBUFFERED: '1' },
};

module.exports = {
  apps: [
    {
      ...common,
      name: 'neuro-dvs-mock-ml',
      script: uvicorn,
      args: ['mock_ml.app:app', '--host', '127.0.0.1', '--port', process.env.NEURO_DVS_MOCK_ML_PORT || '8001'],
    },
    {
      ...common,
      name: 'neuro-dvs-mock-toir',
      script: uvicorn,
      args: ['mock_toir.app:app', '--host', '127.0.0.1', '--port', process.env.NEURO_DVS_MOCK_TOIR_PORT || '8002'],
    },
  ],
};
