/**
 * 同步账户凭据更新 / 密钥轮换弹窗（支持留空保留原值与 .pem/.key 文件导入）。
 */
import { useRef, useState } from "react";
import { KeyRound, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { postJson } from "@/lib/use-api";

export interface CredentialFieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  multiline?: boolean;
  placeholder?: string;
  hint?: string;
  fileAccept?: string;
}

export function AccountCredentialsDialog({
  accountId,
  accountName,
  brokerName,
  fields,
  onUpdated,
}: {
  accountId: string;
  accountName: string;
  brokerName: string;
  fields: CredentialFieldSpec[];
  onUpdated?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const reset = () => {
    setValues({});
    setError("");
  };

  const handleFile = (key: string, file: File | undefined) => {
    if (!file) return;
    if (file.size > 64 * 1024) {
      setError("密钥文件过大（不能超过 64 KB）");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result.trim() : "";
      setValues((prev) => ({ ...prev, [key]: text }));
      setError("");
    };
    reader.onerror = () => setError("读取密钥文件失败");
    reader.readAsText(file);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const hasAny = Object.values(values).some((v) => v.trim() !== "");
    if (!hasAny) {
      setError("请至少填写一个需要更新的字段");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await postJson(
        `/api/accounts/${encodeURIComponent(accountId)}/credentials`,
        { credentials: values, test: true },
        "PATCH",
      );
      setOpen(false);
      reset();
      onUpdated?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "凭据更新失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 px-2 text-xs">
          <KeyRound />
          更新密钥
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>更新 {accountName} 的连接凭据</DialogTitle>
          <DialogDescription>
            {brokerName} · 留空的字段将保持当前已保存的值不变。保存前会自动测试连接。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          {fields.map((field) => (
            <div key={field.key} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`cred-${accountId}-${field.key}`}>
                  {field.label}
                  {field.optional ? (
                    <span className="ml-1 text-xs text-muted-foreground">（可选）</span>
                  ) : null}
                </Label>
                {field.fileAccept && (
                  <>
                    <input
                      ref={(el) => {
                        fileRefs.current[field.key] = el;
                      }}
                      type="file"
                      accept={field.fileAccept}
                      className="hidden"
                      onChange={(e) => {
                        handleFile(field.key, e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => fileRefs.current[field.key]?.click()}
                    >
                      <Upload className="h-3 w-3" />
                      导入文件
                    </Button>
                  </>
                )}
              </div>
              {field.multiline ? (
                <Textarea
                  id={`cred-${accountId}-${field.key}`}
                  rows={4}
                  className="font-mono text-xs"
                  autoComplete="off"
                  spellCheck={false}
                  value={values[field.key] ?? ""}
                  onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={field.placeholder ?? "留空以保持现有值"}
                />
              ) : (
                <Input
                  id={`cred-${accountId}-${field.key}`}
                  type={field.secret === false ? "text" : "password"}
                  autoComplete="off"
                  value={values[field.key] ?? ""}
                  onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={field.placeholder ?? "留空以保持现有值"}
                />
              )}
              {field.hint && <p className="text-xs text-muted-foreground">{field.hint}</p>}
            </div>
          ))}
          {error && (
            <p role="alert" className="text-xs text-loss">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "正在验证并保存…" : "验证并保存"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
