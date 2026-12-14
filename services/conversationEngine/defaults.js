"use strict";

const DEFAULT_CONVERSATION_ENGINE = process.env.STARTUP_CONVERSATION_ENGINE === "v40" ? "v40" : "v50";
const noThemeLock = engine => engine === "v40" || engine === "v50";

module.exports = { DEFAULT_CONVERSATION_ENGINE, noThemeLock };
