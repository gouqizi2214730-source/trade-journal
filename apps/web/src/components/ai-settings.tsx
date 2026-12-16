"use client";

import { useEffect, useState } from "react";
import {
  AI_DEFAULT_MODELS,
  AI_KEY_VARIABLES,
  AI_PROVIDER_NAMES,
  AI_PROVIDERS,
  type AiProvider,
  type AiSettingsPayload,
} from "@fupanbook/shared/ai-settings";
import { postJson, useApi } from "@/lib/use-api";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { OptionSelect } from "./ui/option-select";

export function AiSettings() {
  const { data, error, loading, refresh } = useApi<AiSettingsPayload>("/api/settings");
  const [provider, setProvider] = useState<AiProvider>("anthropic");
  const [model, setModel] = useState(AI_DEFAULT_MODELS.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    if (!data) return;
    setProvider(data.aiProvider);
    setModel(data.aiModel);
    setBaseUrl(data.aiConnections.compatible.baseUrl ?? "");
  }, [data]);

  const connection = data?.aiConnections[provider];
  const environment = connection?.source === "environment";
  const compatible = provider === "compatible";
  const name = AI_PROVIDER_NAMES[provider];
  const disabled = busy || loading || !data;
  const keyHint = environment
    ? `正在使用服务器环境中的 ${AI_KEY_VARIABLES[provider]}。如需更新密钥，请在服务器上修改或删除该变量。`
    : compatible
      ? connection?.source === "saved"
        ? "留空则保留已保存的密钥。保存不同的服务器地址会删除它。"
        : "仅在你的服务器需要时填写。"
      : connection?.configured
        ? "留空则保留已保存的密钥，或输入新密钥替换。"
        : "填入 API 密钥并保存后即可使用此服务商。";

  const save = async (remove = false) => {
    setBusy(true);
    setFailure("");
    setSaved("");
    try {
      await postJson(
        "/api/settings",
        remove
          ? {
              [`${provider}Key`]: null,
            }
          : {
              aiProvider: provider,
              aiModel: model.trim(),
              ...(compatible ? { compatibleBaseUrl: baseUrl.trim() } : {}),
              ...(apiKey.trim() ? { [`${provider}Key`]: apiKey.trim() } : {}),
            },
        "PATCH",
      );
      setApiKey("");
      setSaved(remove ? `${name} key removed.` : `${name} settings saved.`);
      refresh();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "Couldn’t save AI settings.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id="ai-settings" className="scroll-mt-24">
      <CardHeader>
        <CardTitle>AI（使用你自己的密钥）</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          使用 Anthropic、OpenAI 或兼容 OpenAI 的服务器（如 Ollama、LM
          Studio、OpenRouter、DeepSeek）来生成回顾、交易点评和「问问日志」。密钥加密保存，AI
          请求从你的电脑直接发送到所选服务商。
        </p>
        {data && (
          <p className="text-xs text-muted-foreground">
            当前服务商： {AI_PROVIDER_NAMES[data.aiProvider]} ·{" "}
            {data.aiConfigured
              ? data.aiProvider === "compatible"
                ? "已在服务器配置"
                : "已配置密钥"
              : "未配置"}
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="ai-provider">服务商</Label>
            <OptionSelect
              id="ai-provider"
              value={provider}
              disabled={disabled}
              onValueChange={(value) => {
                const next = value as AiProvider;
                setProvider(next);
                setModel(data?.aiConnections[next].model ?? AI_DEFAULT_MODELS[next]);
                setApiKey("");
                setSaved("");
                setFailure("");
              }}
            >
              {AI_PROVIDERS.map((id) => (
                <option key={id} value={id}>
                  {AI_PROVIDER_NAMES[id]}
                </option>
              ))}
            </OptionSelect>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ai-model">模型 ID</Label>
            <Input
              id="ai-model"
              value={model}
              disabled={disabled}
              placeholder={compatible ? "例如 llama3.1:8b" : AI_DEFAULT_MODELS[provider]}
              onChange={(event) => {
                setModel(event.target.value);
                setSaved("");
              }}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          使用你的服务商账户或服务器上可用的文本模型。每个服务商各自保存模型和密钥。
        </p>
        {compatible && (
          <div className="space-y-1">
            <Label htmlFor="ai-base-url">服务器地址</Label>
            <Input
              id="ai-base-url"
              type="url"
              value={baseUrl}
              disabled={disabled}
              placeholder="http://localhost:11434/v1"
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setSaved("");
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="text-xs text-muted-foreground">
              你的服务器文档中给出的 API 根地址，通常以 /v1 结尾，例如 Ollama 的
              http://localhost:11434/v1、OpenRouter 的 https://openrouter.ai/api/v1、DeepSeek 的
              https://api.deepseek.com/v1。运行日志的电脑必须能访问该地址。
            </p>
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="ai-api-key">{compatible ? "API 密钥（可选）" : `${name} API 密钥`}</Label>
          <Input
            id="ai-api-key"
            type="password"
            value={apiKey}
            disabled={disabled || environment}
            onChange={(event) => {
              setApiKey(event.target.value);
              setSaved("");
            }}
            placeholder={
              connection?.source
                ? "已配置密钥"
                : compatible
                  ? "可选"
                  : provider === "anthropic"
                    ? "sk-ant-…"
                    : "sk-…"
            }
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">{keyHint}</p>
        </div>
        {(error || failure) && (
          <p role="alert" className="text-xs text-destructive">
            {failure || error}
          </p>
        )}
        {saved && (
          <p role="status" className="text-xs text-profit">
            {saved}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={
              disabled ||
              !model.trim() ||
              (compatible ? !baseUrl.trim() : !apiKey.trim() && !connection?.configured)
            }
            onClick={() => save()}
          >
            {busy ? "保存中…" : "保存 AI 设置"}
          </Button>
          {connection?.source === "saved" && (
            <Button variant="outline" disabled={disabled} onClick={() => save(true)}>
              移除 {name} 密钥
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
