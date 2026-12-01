module.exports = ({ env }) => ({
  host: env('HOST', '0.0.0.0'),
  port: env.int('PORT', 1337),
  url: env('PUBLIC_URL', ''),
  proxy: { koa: env.bool('IS_PROXIED', false) },
  app: {
    keys: env.array('APP_KEYS'),
  },
  webhooks: {
    populateRelations: env.bool('WEBHOOKS_POPULATE_RELATIONS', false),
  },
  // Built-in MCP server at POST /mcp for AI clients (admin token required), see DEPLOY-VPS.md. Off unless enabled.
  mcp: {
    enabled: env.bool('MCP_ENABLED', false),
  },
});
