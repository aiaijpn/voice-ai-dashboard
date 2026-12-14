"use strict";

const startup = process.env.STARTUP_CONVERSATION_ENGINE?.trim().toLowerCase();
const DEFAULT_CONVERSATION_ENGINE = ["v40", "v50", "v51"].includes(startup) ? startup : "v51";
const noThemeLock = engine => ["v40", "v50", "v51"].includes(engine);

module.exports = { DEFAULT_CONVERSATION_ENGINE, noThemeLock };
