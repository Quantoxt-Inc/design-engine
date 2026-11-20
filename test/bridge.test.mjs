// Phase 9 bridge mirror: the same unit tests that run in MOTION DESIGN
// (lib/*.test.mjs, studio/*.test.mjs there) run here against
// bridge/motion-design/, the master copy. One import per suite — the cases
// themselves live in the bridge files so the two runs can never drift.
import '../bridge/motion-design/lib/web-motion.test.mjs';
import '../bridge/motion-design/lib/replay-example.test.mjs';
import '../bridge/motion-design/studio/refs-import.test.mjs';
