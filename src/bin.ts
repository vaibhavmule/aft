#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
/**
 * aft binary entry — load CLI with Node SQLite ExperimentalWarning silenced.
 * (process.on('warning') does not suppress this particular warning on Node 22+.)
 */
await import("./cli.js");
