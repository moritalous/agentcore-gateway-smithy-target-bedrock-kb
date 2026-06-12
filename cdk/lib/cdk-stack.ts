import * as path from "node:path";
import * as bedrock from "aws-cdk-lib/aws-bedrock";
import * as bedrockagentcore from "aws-cdk-lib/aws-bedrockagentcore";
import * as iam from "aws-cdk-lib/aws-iam";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as s3vectors from "aws-cdk-lib/aws-s3vectors";
import * as cdk from "aws-cdk-lib/core";
import type { Construct } from "constructs";

export class CdkStack extends cdk.Stack {
	constructor(scope: Construct, id: string, props?: cdk.StackProps) {
		super(scope, id, props);

		// S3 bucket for documents
		const docsBucket = new s3.Bucket(this, "DocsBucket", {
			blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
			encryption: s3.BucketEncryption.S3_MANAGED,
			enforceSSL: true,
			removalPolicy: cdk.RemovalPolicy.RETAIN,
		});

		// S3 Vectors bucket
		const vectorBucketName =
			`${this.stackName}-${this.account}-${this.region}-vb`.toLowerCase();
		const vectorBucket = new s3vectors.CfnVectorBucket(this, "VectorBucket", {
			vectorBucketName,
		});

		// S3 Vectors index (1024-dim, cosine, float32)
		const vectorIndex = new s3vectors.CfnIndex(this, "VectorIndex", {
			indexName: "bedrock-kb-index",
			vectorBucketName,
			dataType: "float32",
			dimension: 1024,
			distanceMetric: "cosine",
			metadataConfiguration: {
				nonFilterableMetadataKeys: [
					"AMAZON_BEDROCK_TEXT",
					"AMAZON_BEDROCK_METADATA",
				],
			},
		});
		vectorIndex.addDependency(vectorBucket);

		// IAM role for Bedrock Knowledge Base
		const kbRole = new iam.Role(this, "KnowledgeBaseRole", {
			assumedBy: new iam.ServicePrincipal("bedrock.amazonaws.com", {
				conditions: {
					StringEquals: { "aws:SourceAccount": this.account },
				},
			}),
		});

		kbRole.addToPolicy(
			new iam.PolicyStatement({
				actions: ["bedrock:InvokeModel"],
				resources: [
					`arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
				],
			}),
		);

		kbRole.addToPolicy(
			new iam.PolicyStatement({
				actions: ["s3:GetObject", "s3:ListBucket"],
				resources: [docsBucket.bucketArn, `${docsBucket.bucketArn}/*`],
			}),
		);

		kbRole.addToPolicy(
			new iam.PolicyStatement({
				actions: [
					"s3vectors:GetIndex",
					"s3vectors:ListIndexes",
					"s3vectors:PutVectors",
					"s3vectors:GetVectors",
					"s3vectors:QueryVectors",
					"s3vectors:DeleteVectors",
					"s3vectors:ListVectors",
				],
				resources: [
					`arn:aws:s3vectors:${this.region}:${this.account}:bucket/${vectorBucketName}`,
					`arn:aws:s3vectors:${this.region}:${this.account}:bucket/${vectorBucketName}/index/*`,
				],
			}),
		);

		// IAM role for AgentCore Gateway
		const gatewayRole = new iam.Role(this, "GatewayRole", {
			assumedBy: new iam.ServicePrincipal("bedrock-agentcore.amazonaws.com", {
				conditions: {
					StringEquals: { "aws:SourceAccount": this.account },
				},
			}),
		});

		gatewayRole.addToPolicy(
			new iam.PolicyStatement({
				actions: ["bedrock:Retrieve"],
				resources: [
					`arn:aws:bedrock:${this.region}:${this.account}:knowledge-base/*`,
				],
			}),
		);

		gatewayRole.addToPolicy(
			new iam.PolicyStatement({
				actions: ["s3:GetObject"],
				resources: [`${docsBucket.bucketArn}/smithy-models/*`],
			}),
		);

		// Bedrock Knowledge Base (S3 Vectors storage)
		const knowledgeBase = new bedrock.CfnKnowledgeBase(this, "KnowledgeBase", {
			name: `${this.stackName}-kb`,
			roleArn: kbRole.roleArn,
			knowledgeBaseConfiguration: {
				type: "VECTOR",
				vectorKnowledgeBaseConfiguration: {
					embeddingModelArn: `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
				},
			},
			storageConfiguration: {
				type: "S3_VECTORS",
				s3VectorsConfiguration: {
					vectorBucketArn: vectorBucket.attrVectorBucketArn,
					indexArn: vectorIndex.attrIndexArn,
				},
			},
		});
		knowledgeBase.addDependency(vectorIndex);
		knowledgeBase.node.addDependency(kbRole);

		// Bedrock Data Source (S3)
		const dataSource = new bedrock.CfnDataSource(this, "DataSource", {
			name: `${this.stackName}-ds`,
			knowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
			dataSourceConfiguration: {
				type: "S3",
				s3Configuration: {
					bucketArn: docsBucket.bucketArn,
					inclusionPrefixes: ["documents/"],
				},
			},
		});

		// AgentCore Gateway (MCP, AWS_IAM)
		const gateway = new bedrockagentcore.CfnGateway(this, "Gateway", {
			name: `${this.stackName}-gw`,
			authorizerType: "AWS_IAM",
			protocolType: "MCP",
			roleArn: gatewayRole.roleArn,
			protocolConfiguration: {
				mcp: {
					instructions:
						"Queries a knowledge base and retrieves information from it.",
				},
			},
		});
		gateway.node.addDependency(gatewayRole);

		// Deploy documents placeholder
		new s3deploy.BucketDeployment(this, "DocumentsDeployment", {
			sources: [
				s3deploy.Source.asset(path.join(__dirname, "../assets/documents")),
			],
			destinationBucket: docsBucket,
			destinationKeyPrefix: "documents",
			prune: false,
		});

		// Deploy Smithy model
		const smithyDeployment = new s3deploy.BucketDeployment(
			this,
			"SmithyModelDeployment",
			{
				sources: [
					s3deploy.Source.asset(
						path.join(__dirname, "../assets/smithy-models"),
					),
				],
				destinationBucket: docsBucket,
				destinationKeyPrefix: "smithy-models",
			},
		);

		// AgentCore Gateway Target (Smithy model)
		const gatewayTarget = new bedrockagentcore.CfnGatewayTarget(
			this,
			"GatewayTarget",
			{
				name: `${this.stackName}-target`,
				gatewayIdentifier: gateway.attrGatewayIdentifier,
				credentialProviderConfigurations: [
					{
						credentialProviderType: "GATEWAY_IAM_ROLE",
					},
				],
				targetConfiguration: {
					mcp: {
						smithyModel: {
							s3: {
								uri: `s3://${docsBucket.bucketName}/smithy-models/retrieve-only.json`,
							},
						},
					},
				},
			},
		);

		gatewayTarget.node.addDependency(smithyDeployment);

		// Outputs
		new cdk.CfnOutput(this, "DocsBucketName", { value: docsBucket.bucketName });
		new cdk.CfnOutput(this, "VectorBucketName", { value: vectorBucketName });
		new cdk.CfnOutput(this, "KnowledgeBaseId", {
			value: knowledgeBase.attrKnowledgeBaseId,
		});
		new cdk.CfnOutput(this, "DataSourceId", {
			value: dataSource.attrDataSourceId,
		});
		new cdk.CfnOutput(this, "GatewayId", {
			value: gateway.attrGatewayIdentifier,
		});
		new cdk.CfnOutput(this, "GatewayUrl", { value: gateway.attrGatewayUrl });
		new cdk.CfnOutput(this, "GatewayTargetId", {
			value: gatewayTarget.attrTargetId,
		});
	}
}
