# SST v3 / Pulumi SurrealDB on TiKV over AWS EKS

Production-hardened **SST v3 (Ion) + Pulumi** deployment of **SurrealDB v2.2.2** backed by a **TiKV / PD cluster (`TiDB Operator v1.6.1`, TiDB `v8.5.0`)** on AWS EKS, paired with a connected **Hono v4** API service.

> See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full architecture diagram, environment variables, troubleshooting guide, and safe cleanup instructions.

## What Was Fixed

- **Valid SST v3 entry (`sst.config.ts`)**: Replaced invalid SST v2 `app.addResource` / `app.addService` calls with `$config`, `sst.aws.Vpc`, `setupSurrealdb(vpc, cfg)`, and `sst.aws.Function`.
- **Complete Pulumi EKS + TiKV stack (`surrealdb.ts`, `src/config.ts`)**: Added missing `@pulumi/aws`, `@pulumi/eks`, `@pulumi/kubernetes`, and `@pulumi/pulumi` imports, private-subnet dedicated node groups with matching taints/tolerations, encrypted `gp3` storage class, IRSA OIDC role for `aws-ebs-csi-driver`, Kubernetes Secret + `pulumi.secret` SurrealDB credentials (`auth: true`), and removed conflicting ALB annotations on Kong ingress.
- **SurrealDB v1.3+ Hono API (`examples/hono-service/index.ts`)**: Updated `signin({ username, password })` and `use({ namespace, database })`, replaced startup `process.exit(1)` with reconnect-safe lazy pooling, added DB-probing `GET /health` (`503` when unreachable), full user CRUD validation, and `hono/aws-lambda` `handler` export.
- **Package hygiene (`package.json`, `examples/hono-service/package.json`)**: Fixed malformed `"typescript": "^5.3.3t "` version string and aligned SST v3 / Pulumi dependencies.
- **Local TiKV parity (`docker-compose.local.yml`)**: Single-command `pd + tikv + surrealdb (tikv://pd:2379)` stack matching EKS topology.

## Quickstart & Verification

```bash
# Run deterministic local infrastructure & security validation tests
npm test

# Start local TiKV + SurrealDB stack for end-to-end Hono testing
npm run dev:local

# Deploy to AWS EKS (requires configured AWS CLI + IAM permissions)
export SURREALDB_PASS="$(openssl rand -base64 24)"
npx sst deploy --stage dev
```

## Cleanup

```bash
npx sst remove --stage dev
```
