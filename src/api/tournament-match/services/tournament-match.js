'use strict';

/**
 * tournament-match service.
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::tournament-match.tournament-match');
