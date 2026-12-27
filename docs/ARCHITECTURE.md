# Architecture & Deployment Documentation

## Infrastructure Diagram

```mermaid
flowchart LR
  Client["HTTPS Client"] --> Hono["SST AWS Lambda (Hono v4 API)"]
  Hono -->|"VPC Private Subnet"| NLB["Internal AWS NLB (:8000/rpc)"]
  NLB --> Surreal["SurrealDB v2.2.2 (EKS Deployment, auth=true)"]
  Surreal -->|"tikv://basic-pd.tidb-cluster.svc.cluster.local:2379"| PD["TiDB Operator PD NodeGroup"]
  PD --> TiKV["TiKV Distributed KV NodeGroup (gp3 Encrypted EBS)"]
  TiKV --> EBS["AWS EBS CSI Driver (IRSA OIDC)"]
```

## Key Fixes Over Baseline Repository

1. **Valid SST v3 Ion Entry (`sst.config.ts`)**: Removed invalid `app.addResource`/`app.addService` calls and wired `sst.aws.Vpc`, `setupSurrealdb(vpc, cfg)`, and `sst.aws.Function` properly.
2. **Complete Pulumi Imports & Auth Hardening (`surrealdb.ts`)**: Added missing `@pulumi/aws`, `@pulumi/eks`, `@pulumi/kubernetes`, and `@pulumi/pulumi` imports; moved dedicated node groups into private subnets; enabled EBS CSI IRSA (`sts:AssumeRoleWithWebIdentity`); encrypted `gp3` storage class; replaced insecure `auth: false` with Kubernetes Secret + `pulumi.secret` credentials; removed conflicting ALB/Kong ingress annotations.
3. **Production-Safe Hono Service (`examples/hono-service/index.ts`)**: Fixed SurrealDB JS SDK v1.3+ `signin({ username, password })` and `use({ namespace, database })` signatures, removed fatal `process.exit(1)` from serverless handler, added reconnect-safe lazy pool, real DB probe `/health` (`503` on failure), full CRUD + input validation, and `hono/aws-lambda` `handler` export.
4. **Package Hygiene (`examples/hono-service/package.json`)**: Fixed broken `"typescript": "^5.3.3t "` version string.
5. **Local TiKV Parity (`docker-compose.local.yml`)**: Provides an exact `pd + tikv + surrealdb (tikv://pd:2379)` local stack for testing before spending AWS EKS credits.

## Required Environment Variables

| Variable | Default | Production Requirement |
| --- | --- | --- |
| `AWS_REGION` | `us-east-1` | Optional |
| `SURREALDB_USER` | `root` | Recommended custom admin |
| `SURREALDB_PASS` | `dev-only-change-me-1234` (dev only) | **Required >= 12 chars in prod** |
| `SURREALDB_NS` | `app` | Optional |
| `SURREALDB_DB` | `main` | Optional |
| `SURREALDB_AUTH` | `true` | Keep `true` |
| `SURREALDB_PUBLIC_INGRESS` | `false` | `true` only if exposing Kong HTTPS ingress |
| `TIKV_REPLICAS` | `1` (dev) / `3` (prod) | Keep `>= 3` in prod |
| `PD_REPLICAS` | `1` (dev) / `3` (prod) | Keep `>= 3` in prod |

## Step-by-Step Deployment

```bash
# 1. Install dependencies
pnpm install

# 2. Validate configuration & security invariants locally
node --test tests/validate-infra.test.mjs

# 3. Deploy dev cluster (requires configured AWS CLI + IAM EKS permissions)
export SURREALDB_PASS="$(openssl rand -base64 24)"
npx sst deploy --stage dev

# 4. Deploy production (3-AZ HA, protected remove)
export SST_STAGE=production
npx sst deploy --stage production
```

## Troubleshooting

- **EBS PVC stuck in `Pending`**: Verify `aws-ebs-csi-driver` addon status and confirm IRSA role trust policy matches `kube-system:ebs-csi-controller-sa`.
- **TiKV pods unschedulable**: Confirm node groups carry taint `dedicated=tikv:NoSchedule` matching the `TidbCluster` tolerations.
- **SurrealDB connection timeout from Lambda**: Confirm Lambda sits in the same VPC subnets with outbound TCP `8000` permitted to the internal NLB security group.

## Safe Cleanup

```bash
npx sst remove --stage dev
```

Before deleting a production cluster, verify EBS snapshots exist for TiKV PVCs because `removal: "retain"` preserves data volumes.
