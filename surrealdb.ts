import * as aws from "@pulumi/aws";
import * as eks from "@pulumi/eks";
import * as kubernetes from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import type { InfraConfig } from "./src/config";

export interface SurrealDbClusterOutput {
  clusterName: pulumi.Output<string>;
  kubeconfig: pulumi.Output<any>;
  pdEndpoint: pulumi.Output<string>;
  surrealdbUrl: pulumi.Output<string>;
  surrealdbPassword: pulumi.Output<string>;
}

/**
 * Provisions an AWS EKS cluster with dedicated tainted managed node groups
 * for TiDB Operator (PD, TiKV, TiDB) and deploys SurrealDB backed by TiKV.
 */
export async function setupSurrealdb(
  vpc: sst.aws.Vpc,
  cfg: InfraConfig
): Promise<SurrealDbClusterOutput> {
  const cluster = new eks.Cluster("SurrealDBCluster", {
    vpcId: vpc.id,
    version: cfg.kubernetesVersion,
    privateSubnetIds: vpc.privateSubnets,
    publicSubnetIds: vpc.publicSubnets,
    createOidcProvider: true,
    instanceType: "t3.medium",
    desiredCapacity: 2,
    minSize: 1,
    maxSize: 3,
    storageClasses: {
      gp3: {
        type: "gp3",
        encrypted: true,
        allowVolumeExpansion: true,
      },
    },
    endpointPublicAccess: true,
    endpointPrivateAccess: true,
    enabledClusterLogTypes: ["api", "audit", "authenticator"],
    clusterSecurityGroup: vpc.nodes.securityGroup,
  });

  // Explicit IAM policy for AWS EBS CSI Driver on worker node role
  const ebsCsiRole = new aws.iam.Role("ebs-csi-driver-role", {
    assumeRolePolicy: pulumi
      .all([cluster.oidcProviderArn, cluster.oidcProviderUrl])
      .apply(([arn, url]) => {
        if (!arn || !url) {
          throw new Error("EKS OIDC provider ARN/URL missing; cannot configure IRSA for EBS CSI Driver.");
        }
        const host = url.replace(/^https?:\/\//, "");
        return JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Federated: arn },
              Action: "sts:AssumeRoleWithWebIdentity",
              Condition: {
                StringEquals: {
                  [`${host}:sub`]: "system:serviceaccount:kube-system:ebs-csi-controller-sa",
                  [`${host}:aud`]: "sts.amazonaws.com",
                },
              },
            },
          ],
        });
      }),
  });

  new aws.iam.RolePolicyAttachment("ebs-csi-driver-policy", {
    role: ebsCsiRole.name,
    policyArn: "arn:aws:iam::aws:policy/service-role/AmazonEBSCSIDriverPolicy",
  });

  const ebsCsiDriverAddon = new aws.eks.Addon("aws-ebs-csi-driver", {
    clusterName: cluster.eksCluster.name,
    addonName: "aws-ebs-csi-driver",
    serviceAccountRoleArn: ebsCsiRole.arn,
    resolveConflictsOnCreate: "OVERWRITE",
    resolveConflictsOnUpdate: "OVERWRITE",
  });

  const instanceRoleArn = cluster.instanceRoles.apply((roles) => {
    if (!roles.length) {
      throw new Error("EKS cluster created without an instance role.");
    }
    return roles[0].arn;
  });

  // Dedicated Managed Node Groups (private subnets + taint isolation)
  const pdNodeGroup = new eks.ManagedNodeGroup("pd-nodegroup", {
    cluster,
    nodeGroupName: "pd-nodes",
    instanceTypes: [cfg.pdInstanceType],
    amiType: "AL2023_ARM_64_STANDARD",
    scalingConfig: {
      desiredSize: cfg.pdReplicas,
      minSize: cfg.pdReplicas,
      maxSize: Math.max(cfg.pdReplicas, 3),
    },
    labels: { dedicated: "pd" },
    taints: [{ key: "dedicated", value: "pd", effect: "NO_SCHEDULE" }],
    subnetIds: vpc.privateSubnets,
    nodeRoleArn: instanceRoleArn,
  });

  const tikvNodeGroup = new eks.ManagedNodeGroup("tikv-nodegroup", {
    cluster,
    nodeGroupName: "tikv-nodes",
    instanceTypes: [cfg.tikvInstanceType],
    amiType: "AL2023_ARM_64_STANDARD",
    scalingConfig: {
      desiredSize: cfg.tikvReplicas,
      minSize: cfg.tikvReplicas,
      maxSize: Math.max(cfg.tikvReplicas, 5),
    },
    labels: { dedicated: "tikv" },
    taints: [{ key: "dedicated", value: "tikv", effect: "NO_SCHEDULE" }],
    subnetIds: vpc.privateSubnets,
    nodeRoleArn: instanceRoleArn,
  });

  const tidbNodeGroup = new eks.ManagedNodeGroup("tidb-nodegroup", {
    cluster,
    nodeGroupName: "tidb-nodes",
    instanceTypes: [cfg.tidbInstanceType],
    amiType: "AL2023_ARM_64_STANDARD",
    scalingConfig: {
      desiredSize: cfg.tidbReplicas,
      minSize: cfg.tidbReplicas,
      maxSize: Math.max(cfg.tidbReplicas, 3),
    },
    labels: { dedicated: "tidb" },
    taints: [{ key: "dedicated", value: "tidb", effect: "NO_SCHEDULE" }],
    subnetIds: vpc.privateSubnets,
    nodeRoleArn: instanceRoleArn,
  });

  const provider = new kubernetes.Provider("eks-provider", {
    kubeconfig: cluster.kubeconfig,
  });

  const tidbCrds = new kubernetes.yaml.ConfigFile(
    "tidb-crds",
    {
      file: `https://raw.githubusercontent.com/pingcap/tidb-operator/${cfg.tidbOperatorVersion}/manifests/crd.yaml`,
    },
    { provider }
  );

  const tidbOperatorNs = new kubernetes.core.v1.Namespace(
    "tidb-operator-ns",
    { metadata: { name: "tidb-operator" } },
    { provider }
  );

  const tidbOperator = new kubernetes.helm.v3.Release(
    "tidb-operator",
    {
      chart: "tidb-operator",
      version: cfg.tidbOperatorVersion,
      repositoryOpts: { repo: "https://charts.pingcap.org" },
      namespace: "tidb-operator",
    },
    { provider, dependsOn: [tidbCrds, tidbOperatorNs] }
  );

  const tidbClusterNs = new kubernetes.core.v1.Namespace(
    "tidb-cluster-ns",
    { metadata: { name: "tidb-cluster" } },
    { provider }
  );

  const tidbCluster = new kubernetes.apiextensions.CustomResource(
    "tidb-cluster",
    {
      apiVersion: "pingcap.com/v1alpha1",
      kind: "TidbCluster",
      metadata: {
        name: "basic",
        namespace: "tidb-cluster",
      },
      spec: {
        version: cfg.tidbClusterVersion,
        timezone: "UTC",
        tlsCluster: { enabled: false },
        pd: {
          replicas: cfg.pdReplicas,
          storageClassName: "gp3",
          requests: { storage: "1Gi" },
          nodeSelector: { dedicated: "pd" },
          tolerations: [{ key: "dedicated", value: "pd", effect: "NoSchedule" }],
        },
        tikv: {
          replicas: cfg.tikvReplicas,
          storageClassName: "gp3",
          requests: { storage: cfg.tikvStorageSize },
          nodeSelector: { dedicated: "tikv" },
          tolerations: [{ key: "dedicated", value: "tikv", effect: "NoSchedule" }],
        },
        tidb: {
          replicas: cfg.tidbReplicas,
          service: { type: "ClusterIP" },
          nodeSelector: { dedicated: "tidb" },
          tolerations: [{ key: "dedicated", value: "tidb", effect: "NoSchedule" }],
        },
      },
    },
    {
      provider,
      dependsOn: [
        tidbOperator,
        tidbClusterNs,
        pdNodeGroup,
        tikvNodeGroup,
        tidbNodeGroup,
        ebsCsiDriverAddon,
      ],
    }
  );

  const surrealNs = new kubernetes.core.v1.Namespace(
    "surrealdb-ns",
    { metadata: { name: "surrealdb" } },
    { provider }
  );

  const surrealSecretPass = pulumi.secret(cfg.surrealPassword);

  const surrealSecret = new kubernetes.core.v1.Secret(
    "surrealdb-root-secret",
    {
      metadata: {
        name: "surrealdb-credentials",
        namespace: "surrealdb",
      },
      stringData: {
        username: cfg.surrealUser,
        password: surrealSecretPass,
      },
    },
    { provider, dependsOn: [surrealNs] }
  );

  const pdEndpoint = pulumi.output("basic-pd.tidb-cluster.svc.cluster.local:2379");

  const surrealValues: Record<string, any> = {
    image: {
      pullPolicy: "IfNotPresent",
      repository: "surrealdb/surrealdb",
      tag: cfg.surrealImageTag,
    },
    service: {
      type: "LoadBalancer",
      port: 8000,
      annotations: cfg.exposePublicIngress
        ? {
            "service.beta.kubernetes.io/aws-load-balancer-type": "nlb",
            "service.beta.kubernetes.io/aws-load-balancer-scheme": "internet-facing",
          }
        : {
            "service.beta.kubernetes.io/aws-load-balancer-type": "nlb",
            "service.beta.kubernetes.io/aws-load-balancer-internal": "true",
          },
    },
    surrealdb: {
      auth: cfg.surrealAuthEnabled,
      path: "tikv://basic-pd.tidb-cluster.svc.cluster.local:2379",
      initial_user: cfg.surrealUser,
      initial_pass: surrealSecretPass,
    },
    ingress: {
      enabled: false,
    },
  };

  if (cfg.exposePublicIngress) {
    const kongNs = new kubernetes.core.v1.Namespace(
      "kong-ns",
      { metadata: { name: "kong" } },
      { provider }
    );
    new kubernetes.helm.v3.Release(
      "kong",
      {
        chart: "ingress",
        repositoryOpts: { repo: "https://charts.konghq.com" },
        version: cfg.kongChartVersion,
        namespace: "kong",
        values: {
          ingressController: { enabled: true },
          proxy: { type: "LoadBalancer" },
        },
      },
      { provider, dependsOn: [kongNs] }
    );
    surrealValues.service.type = "ClusterIP";
    surrealValues.ingress = {
      enabled: true,
      className: "kong",
      annotations: {
        "konghq.com/protocols": "https",
        "konghq.com/strip-path": "false",
      },
    };
  }

  const surrealdb = new kubernetes.helm.v3.Release(
    "surrealdb",
    {
      chart: "surrealdb",
      repositoryOpts: { repo: "https://surrealdb.github.io/helm-charts" },
      version: cfg.surrealChartVersion,
      namespace: "surrealdb",
      values: surrealValues,
    },
    { provider, dependsOn: [tidbCluster, surrealSecret] }
  );

  const surrealService = kubernetes.core.v1.Service.get(
    "surrealdb-svc",
    pulumi.interpolate`${surrealdb.namespace}/${surrealdb.name}`,
    { provider, dependsOn: [surrealdb] }
  );

  const surrealdbUrl = pulumi
    .all([surrealService.status.loadBalancer.ingress, cfg.exposePublicIngress])
    .apply(([ingresses, isPublic]) => {
      const host = ingresses?.[0]?.hostname || ingresses?.[0]?.ip;
      if (host) {
        return `${isPublic ? "https" : "http"}://${host}:8000/rpc`;
      }
      return "http://surrealdb.surrealdb.svc.cluster.local:8000/rpc";
    });

  return {
    clusterName: cluster.eksCluster.name,
    kubeconfig: cluster.kubeconfig,
    pdEndpoint,
    surrealdbUrl,
    surrealdbPassword: surrealSecretPass,
  };
}
