"use strict";

const startup = process.env.STARTUP_CONVERSATION_ENGINE?.trim().toLowerCase();
const noThemeLock = engine => ["v40", "v50", "v51", "v52"].includes(engine);
const DEFAULT_CONVERSATION_ENGINE = noThemeLock(startup) ? startup : "v52";
const usesLineConsent = engine => engine === "v51" || engine === "v52";

module.exports = { DEFAULT_CONVERSATION_ENGINE, noThemeLock, usesLineConsent };
