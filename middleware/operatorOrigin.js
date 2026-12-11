"use strict";

module.exports = function operatorOrigin(req, res, next) {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "same-origin");
  if (req.method !== "POST") return next();
  try {
    const expected = new URL(process.env.HANDOFF_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL ||
      `${req.protocol}://${req.get("host")}`).origin;
    if (!req.get("origin") || req.get("origin") !== expected) return res.sendStatus(403);
  } catch {
    return res.sendStatus(403);
  }
  next();
};
