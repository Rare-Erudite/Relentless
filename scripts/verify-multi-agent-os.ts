import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runAutonomousOsVerificationSuite } from '../server/verificationSuite.ts';
import { loadStore, persistStore } from '../server/store.ts';

async function main() {
  const testOwner = `verify-cli-${crypto.randomUUID().slice(0, 8)}`;
  const useLiveAi = process.argv.includes('--live-ai');

  console.log(`\nRunning RARE Autonomous OS Verification Suite (Tests A–L) | liveAi=${useLiveAi}`);
  const suite = await runAutonomousOsVerificationSuite(testOwner, { useLiveAi });

  console.log(`\nSuite ID: ${suite.id}`);
  console.log(`Passed: ${suite.totalPassed} | Degraded: ${suite.totalDegraded} | Failed: ${suite.totalFailed}\n`);

  for (const r of suite.results) {
    console.log(`[Test ${r.code}] ${r.name} -> ${r.status.toUpperCase()} (${r.durationMs}ms)`);
    console.log(`  Summary : ${r.summary}`);
    console.log(`  Evidence: ${r.evidence}`);
    if (r.notes) console.log(`  Notes   : ${r.notes}`);
  }

  // Clean temporary CLI owner artifacts so dev workspace stays tidy
  const store = loadStore();
  for (const [k, v] of Object.entries(store.missions || {})) {
    if (v.ownerId === testOwner) delete store.missions[k];
  }
  for (const [k, v] of Object.entries(store.memories || {})) {
    if (v.ownerId === testOwner) delete store.memories[k];
  }
  for (const [k, v] of Object.entries(store.documents || {})) {
    if (v.ownerId === testOwner) delete store.documents[k];
  }
  for (const [k, v] of Object.entries(store.projects || {})) {
    if (v.ownerId === testOwner) delete store.projects[k];
  }
  for (const [k, v] of Object.entries(store.proposals || {})) {
    if (v.ownerId === testOwner) delete store.proposals[k];
  }
  for (const [k, v] of Object.entries(store.researchReports || {})) {
    if (v.ownerId === testOwner) delete store.researchReports[k];
  }
  for (const [k, v] of Object.entries(store.studioArtifacts || {})) {
    if (v.ownerId === testOwner) delete store.studioArtifacts[k];
  }
  if (store.deviceStates?.[testOwner]) delete store.deviceStates[testOwner];
  if (store.customAgents?.[testOwner]) delete store.customAgents[testOwner];
  if (store.testSuiteRuns?.[suite.id]) delete store.testSuiteRuns[suite.id];
  persistStore();

  const snapshotPath = path.resolve(process.cwd(), 'data', 'last-verification-summary.json');
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
  fs.writeFileSync(snapshotPath, JSON.stringify(suite, null, 2), 'utf8');

  if (suite.totalFailed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Verification runner fatal error:', err);
  process.exit(1);
});
