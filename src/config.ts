export interface InfraConfig {
  stage: string;
  region: string;
  vpcAzCount: number;
  kubernetesVersion: string;
  tidbOperatorVersion: string;
  tidbClusterVersion: string;
  surrealChartVersion: string;
  surrealImageTag: string;
  kongChartVersion: string;
  pdInstanceType: string;
  pdReplicas: number;
  tikvInstanceType: string;
  tikvReplicas: number;
  tikvStorageSize: string;
  tidbInstanceType: string;
  tidbReplicas: number;
  surrealUser: string;
  surrealPassword: string;
  surrealNamespace: string;
  surrealDatabase: string;
  surrealAuthEnabled: boolean;
  exposePublicIngress: boolean;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) {
    throw new Error(`Invalid ${name}: expected positive integer, received "${raw}"`);
  }
  return n;
}

export function loadInfraConfig(env: Record<string, string | undefined>): InfraConfig {
  const stage = env.SST_STAGE || env.NODE_ENV || "dev";
  const isProd = stage === "production" || stage === "prod";

  const surrealPassword = env.SURREALDB_PASS || (isProd ? "" : "dev-only-change-me-1234");
  if (isProd && surrealPassword.length < 12) {
    throw new Error(
      "SURREALDB_PASS must be set and at least 12 characters long in production."
    );
  }

  return {
    stage,
    region: env.AWS_REGION || "us-east-1",
    vpcAzCount: parsePositiveInt(env.VPC_AZ_COUNT, isProd ? 3 : 2, "VPC_AZ_COUNT"),
    kubernetesVersion: env.EKS_K8S_VERSION || "1.31",
    tidbOperatorVersion: env.TIDB_OPERATOR_VERSION || "v1.6.1",
    tidbClusterVersion: env.TIDB_CLUSTER_VERSION || "v8.5.0",
    surrealChartVersion: env.SURREAL_CHART_VERSION || "0.3.7",
    surrealImageTag: env.SURREAL_IMAGE_TAG || "v2.2.2",
    kongChartVersion: env.KONG_CHART_VERSION || "0.19.0",
    pdInstanceType: env.PD_INSTANCE_TYPE || (isProd ? "c7g.large" : "t4g.small"),
    pdReplicas: parsePositiveInt(env.PD_REPLICAS, isProd ? 3 : 1, "PD_REPLICAS"),
    tikvInstanceType: env.TIKV_INSTANCE_TYPE || (isProd ? "m7g.xlarge" : "m7g.medium"),
    tikvReplicas: parsePositiveInt(env.TIKV_REPLICAS, isProd ? 3 : 1, "TIKV_REPLICAS"),
    tikvStorageSize: env.TIKV_STORAGE_SIZE || (isProd ? "50Gi" : "10Gi"),
    tidbInstanceType: env.TIDB_INSTANCE_TYPE || (isProd ? "c7g.large" : "t4g.medium"),
    tidbReplicas: parsePositiveInt(env.TIDB_REPLICAS, isProd ? 2 : 1, "TIDB_REPLICAS"),
    surrealUser: env.SURREALDB_USER || "root",
    surrealPassword,
    surrealNamespace: env.SURREALDB_NS || "app",
    surrealDatabase: env.SURREALDB_DB || "main",
    surrealAuthEnabled: env.SURREALDB_AUTH !== "false",
    exposePublicIngress: env.SURREALDB_PUBLIC_INGRESS === "true",
  };
}
