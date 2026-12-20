// pm2 config for running 24/7 on a VPS:  pm2 start ecosystem.config.js && pm2 save
// ONE instance in fork mode: the match scheduler, odds engine and crash loop are in-process singletons.
module.exports = {
  apps: [
    {
      name: 'kck-zone',
      script: 'server/index.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_memory_restart: '400M',
      kill_timeout: 6000,
      env: { NODE_ENV: 'production' },
    },
  ],
};
