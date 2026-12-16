import { main } from "../../src/server/main.ts";

// The comment date is part of the arguments hashed into the golden audit record.
await main(() => new Date(2026, 11, 14));
