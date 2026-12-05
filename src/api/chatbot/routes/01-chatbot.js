'use strict';

/** Compact, read-only club data for the Flowise chatbot's tools (see the controller). */
module.exports = {
  routes: [
    {
      method: 'GET',
      path: '/chatbot/:topic',
      handler: 'api::chatbot.chatbot.topic',
      config: { auth: false },
    },
  ],
};
