import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

test("package.json files are valid JSON with no malformed versions", () => {
  for (const rel of ["package.json", "examples/hono-service/package.json"]) {
    const pkg = JSON.parse(read(rel));
    assert.ok(pkg.name, `${rel} missing name`);
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [k, v] of Object.entries(allDeps)) {
      assert.match(String(v), /^[\^~]?\d+\.\d+\.\d+$/, `Invalid semver for ${k} in ${rel}: ${v}`);
    }
  }
});

test("sst.config.ts uses valid SST v3 Ion config without undefined SST v2 calls", () => {
  const src = read("sst.config.ts");
  assert.match(src, /\$config\(/);
  assert.match(src, /setupSurrealdb\(vpc,\s*cfg\)/);
  assert.match(src, /new sst\.aws\.Function\(/);
  assert.doesNotMatch(src, /app\.addResource\(/);
  assert.doesNotMatch(src, /app\.addService\(/);
});

test("surrealdb.ts imports Pulumi providers, hardens auth, uses encrypted gp3, and IRSA", () => {
  const src = read("surrealdb.ts");
  for (const imp of ["@pulumi/aws", "@pulumi/eks", "@pulumi/kubernetes", "@pulumi/pulumi"]) {
    assert.ok(src.includes(imp), `Missing import: ${imp}`);
  }
  assert.ok(src.includes("encrypted: true"), "Missing gp3 encryption");
  assert.ok(src.includes("AmazonEBSCSIDriverPolicy"), "Missing EBS CSI driver policy");
  assert.ok(src.includes("sts:AssumeRoleWithWebIdentity"), "Missing IRSA trust policy");
  assert.ok(src.includes("tikv://basic-pd.tidb-cluster.svc.cluster.local:2379"), "Missing TiKV PD URL");
  assert.ok(src.includes("pulumi.secret(cfg.surrealPassword)"), "Missing secret wrapping");
  assert.doesNotMatch(src, /auth:\s*false/, "Insecure hardcoded auth: false detected");
  assert.doesNotMatch(src, /alb\.ingress\.kubernetes\.io/, "Conflicting ALB annotations on Kong ingress");
});

test("hono service uses SurrealDB v1.3+ API and never calls process.exit(1)", () => {
  const src = read("examples/hono-service/index.ts");
  assert.match(src, /signin\(\{\s*username:/);
  assert.match(src, /use\(\{\s*namespace:/);
  assert.match(src, /export const handler = handle\(app\)/);
  assert.match(src, /\/health/);
  assert.match(src, /503/);
  assert.doesNotMatch(src, /process\.exit\(/);
});

test("src/config.ts enforces production password guard and positive replica checks", () => {
  const src = read("src/config.ts");
  assert.match(src, /SURREALDB_PASS must be set/);
  assert.match(src, /parsePositiveInt/);
  assert.match(src, /isProd \? 3 : 1/);
});

test("docker-compose.local.yml wires pd + tikv + surrealdb v2.2.2", () => {
  const yml = read("docker-compose.local.yml");
  assert.ok(yml.includes("pingcap/pd:v8.5.0"));
  assert.ok(yml.includes("pingcap/tikv:v8.5.0"));
  assert.ok(yml.includes("surrealdb/surrealdb:v2.2.2"));
  assert.ok(yml.includes("tikv://pd:2379"));
});

test("docs/ARCHITECTURE.md documents architecture, env vars, testing, troubleshooting, and cleanup", () => {
  const doc = read("docs/ARCHITECTURE.md");
  for (const h of ["Infrastructure Diagram", "Required Environment Variables", "Step-by-Step Deployment", "Troubleshooting", "Safe Cleanup"]) {
    assert.ok(doc.includes(h), `Missing doc section: ${h}`);
  }
});
