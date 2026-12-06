module.exports = ({ env }) => [
  'strapi::logger',
  'strapi::errors',
  'strapi::security',
  {
    name: 'strapi::cors',
    config: {
      origin: env.array('CORS_ORIGINS', [
        'https://www.hvtdpstainz.at',
        'https://hvtdpstainz.at',
        'http://localhost:4200',
        'https://spielplan.hvtdpstainz.at',
        'https://spielplan-admin.hvtdpstainz.at',
        'http://localhost:4201',
      ]),
    },
  },
  'strapi::poweredBy',
  'strapi::query',
  'strapi::body',
  'strapi::session',
  'strapi::favicon',
  'strapi::public',
];
