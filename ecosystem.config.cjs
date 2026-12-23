module.exports = {
  apps: [
    {
      name: "BIOBOX - Next",
      cwd: "/var/www/frontend/biobox",
      script: "npm",
      args: "run start",
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
