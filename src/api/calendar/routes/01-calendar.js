'use strict';

/** The club calendar of the website's home page (see the controller). */
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/calendar',
      handler: 'api::calendar.calendar.find',
      config: { auth: false },
    },
  ],
};
