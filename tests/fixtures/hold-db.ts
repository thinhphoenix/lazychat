import { ChatDatabase } from "../../src/db.ts";

/**
 * Test fixture: open the chat database in a separate OS process, write one
 * message while the parent test process already has the database open, signal
 * readiness, then keep the connection open for a while. Used to catch database
 * drivers that take an exclusive cross-process file lock.
 */
const path = process.argv[2];
if (!path) throw new Error("usage: hold-db.ts <database-path> [hold-ms]");
const holdMs = Number(process.argv[3] ?? "2500");

const db = await ChatDatabase.open(path);
await db.sendMessage("holder", "from holder process");
process.stdout.write("READY\n");
await new Promise((resolve) => setTimeout(resolve, holdMs));
await db.close();
