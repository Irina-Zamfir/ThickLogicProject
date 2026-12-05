// Lambda entry point (Node.js 22 runtime; the AWS SDK v3 is built in).
// Env vars: TABLE (DynamoDB table, partition key "pk" String), ADMIN_KEY (your secret for the admin view).
// CORS is set on the Function URL itself, not here.
import { readFileSync } from "node:fs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ApiError, createApi } from "./handler.mjs";
import { createClaudeLLM, readClaudeKey, scorePair } from "./verification.mjs";

const TABLE = process.env.TABLE;
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

export const dynamoStore = {
  async get(pk) {
    return (await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk } }))).Item ?? null;
  },
  async put(item, { unique = false } = {}) {
    try {
      await ddb.send(new PutCommand({ TableName: TABLE, Item: item, ...(unique ? { ConditionExpression: "attribute_not_exists(pk)" } : {}) }));
    } catch (e) {
      if (e.name === "ConditionalCheckFailedException") throw Object.assign(new Error("exists"), { code: "exists" });
      throw e;
    }
  },
  async setFields(pk, fields) {
    const keys = Object.keys(fields);
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { pk },
      UpdateExpression: "SET " + keys.map((_, i) => `#k${i} = :v${i}`).join(", "),
      ExpressionAttributeNames: Object.fromEntries(keys.map((k, i) => [`#k${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(keys.map((k, i) => [`:v${i}`, fields[k]])),
    }));
  },
  async delete(pk) {
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk } }));
  },
  async bump(pk) {
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: { pk }, UpdateExpression: "ADD v :one", ExpressionAttributeValues: { ":one": 1 } }));
  },
  async scan(prefix) {
    const items = [];
    let start;
    do {
      const r = await ddb.send(new ScanCommand({
        TableName: TABLE, ExclusiveStartKey: start,
        ...(prefix ? { FilterExpression: "begins_with(pk, :p)", ExpressionAttributeValues: { ":p": prefix } } : {}),
      }));
      items.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    return items;
  },
};

const bank = JSON.parse(readFileSync(new URL("./bank.json", import.meta.url), "utf8"));
// Scoring needs ANTHROPIC_API_KEY in the Lambda's environment; without it pairs wait as "unavailable".
const llm = readClaudeKey() ? createClaudeLLM() : null;
const scorer = llm ? (input) => scorePair(input, llm) : null;
const api = createApi({ store: dynamoStore, bank, adminKey: process.env.ADMIN_KEY, requirePin: process.env.REQUIRE_PIN === "1", scorer });

const reply = (status, body) => ({ statusCode: status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function handler(event) {
  if (event.requestContext?.http?.method !== "POST") return reply(405, { ok: false, error: "POST only." });
  let body;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString("utf8") : event.body ?? "";
    if (raw.length > 20_000) return reply(413, { ok: false, error: "Too much data." });
    body = JSON.parse(raw);
  } catch {
    return reply(400, { ok: false, error: "Bad request." });
  }
  try {
    return reply(200, { ok: true, ...(await api(body)) });
  } catch (e) {
    if (e instanceof ApiError) return reply(e.status, { ok: false, code: e.code, error: e.message });
    console.error(e);
    return reply(500, { ok: false, error: "Something went wrong on the server. Try again." });
  }
}
