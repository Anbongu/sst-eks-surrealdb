/// <reference path="./.sst/platform/config.d.ts" />

import { setupSurrealdb } from "./surrealdb";
import { loadInfraConfig } from "./src/config";

export default $config({
  app(input) {
    return {
      name: "sst-eks-surrealdb",
      removal: input?.stage === "production" ? "retain" : "remove",
      protect: ["production"].includes(input?.stage),
      home: "aws",
      providers: {
        aws: {
          region: process.env.AWS_REGION || "us-east-1",
        },
        eks: true,
        kubernetes: true,
      },
    };
  },
  async run() {
    const cfg = loadInfraConfig(process.env);

    const vpc = new sst.aws.Vpc("SurrealDBVpc", {
      nat: "ec2",
      az: cfg.vpcAzCount,
    });

    const db = await setupSurrealdb(vpc, cfg);

    const honoApi = new sst.aws.Function("HonoSurrealService", {
      handler: "examples/hono-service/index.handler",
      url: true,
      runtime: "nodejs22.x",
      timeout: "30 seconds",
      vpc,
      environment: {
        SURREALDB_URL: db.surrealdbUrl,
        SURREALDB_USER: cfg.surrealUser,
        SURREALDB_PASS: db.surrealdbPassword,
        SURREALDB_NS: cfg.surrealNamespace,
        SURREALDB_DB: cfg.surrealDatabase,
      },
    });

    return {
      clusterName: db.clusterName,
      pdEndpoint: db.pdEndpoint,
      surrealdbUrl: db.surrealdbUrl,
      honoApiUrl: honoApi.url,
    };
  },
});
