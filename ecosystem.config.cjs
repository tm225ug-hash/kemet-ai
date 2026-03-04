module.exports = {
    apps: [
        {
            name: "kemet-ai-server",
            script: "npm",
            args: "start",
            env: {
                NODE_ENV: "production",
                PORT: 3000
            },
            instances: 1,      // Or "max" for cluster mode if using RedisQueue
            autorestart: true,
            watch: false,
            max_memory_restart: "1G"
        }
    ]
};
