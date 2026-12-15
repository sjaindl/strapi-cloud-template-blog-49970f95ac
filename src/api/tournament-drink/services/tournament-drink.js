'use strict';

/**
 * tournament-drink service.
 */

const { createCoreService } = require('@strapi/strapi').factories;

module.exports = createCoreService('api::tournament-drink.tournament-drink');
