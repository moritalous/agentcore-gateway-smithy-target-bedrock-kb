import json
import os
import urllib.request

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from dotenv import load_dotenv

load_dotenv()

session = boto3.Session()
creds = session.get_credentials().get_frozen_credentials()

region = os.environ["REGION"]
gateway_id = os.environ["GATEWAY_ID"]
kb_id = os.environ["KB_ID"]

url = f"https://{gateway_id}.gateway.bedrock-agentcore.{region}.amazonaws.com/mcp"


def call_mcp(payload):
    data = json.dumps(payload).encode()
    request = AWSRequest(
        method="POST",
        url=url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
    )
    SigV4Auth(creds, "bedrock-agentcore", region).add_auth(request)
    req = urllib.request.Request(url, data=data, headers=dict(request.headers))
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode())


result = call_mcp({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})

print(json.dumps(result, indent=2, ensure_ascii=False))

result = call_mcp(
    {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "BedrockKbGatewayStack-target___Retrieve",
            "arguments": {
                "knowledgeBaseId": kb_id,
                "retrievalQuery": {"text": "AgentCore"},
                "Region": region,
            },
        },
    }
)
print(json.dumps(result, indent=2, ensure_ascii=False))
