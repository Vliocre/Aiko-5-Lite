module.exports = {
  apps: [{
    name: "aiko-5-lite",
    cwd: __dirname,
    script: "dist/index.js",
    instances: 1,
    exec_mode: "fork",
    node_args: "--max-old-space-size=192",
    max_memory_restart: "350M",
    restart_delay: 3000,
    env: {
      NODE_ENV: "production",
      TZ: "Asia/Jakarta",
      MALLOC_ARENA_MAX: "2",
      UV_THREADPOOL_SIZE: "2"
    }
  }]
};
