import { FileIcon, LinkIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@school-os/ui/components/button";
import { ErrorText } from "@school-os/ui/components/error-text";
import { Input } from "@school-os/ui/components/input";

/** A stored file or a web link, as the contract's WorkAttachment. */
export type AttachmentItem =
  | { kind: "file"; key: string; name: string; type: string }
  | { kind: "link"; url: string };

const labelOf = (a: AttachmentItem) => (a.kind === "file" ? a.name : a.url);

/** Files and links on a piece of work. Files without a download address show their name only. */
export function AttachmentList({
  items,
  hrefFor,
  onRemove,
  removeLabel,
}: {
  items: AttachmentItem[];
  hrefFor: (key: string) => string | undefined;
  onRemove?: (index: number) => void;
  /** Read aloud with the attachment's name, for example "Remove sheet.pdf". */
  removeLabel?: (name: string) => string;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((a, i) => {
        const href = a.kind === "file" ? hrefFor(a.key) : a.url;
        const Icon = a.kind === "file" ? FileIcon : LinkIcon;
        return (
          <li key={`${labelOf(a)}-${i}`} className="flex min-w-0 items-center gap-2 text-sm">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            {href ? (
              <a
                href={href}
                target={a.kind === "link" ? "_blank" : undefined}
                rel="noreferrer"
                className="min-w-0 truncate text-primary underline-offset-4 hover:underline"
                dir="auto"
              >
                {labelOf(a)}
              </a>
            ) : (
              <span className="min-w-0 truncate" dir="auto">
                {labelOf(a)}
              </span>
            )}
            {onRemove && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={removeLabel?.(labelOf(a))}
                onClick={() => onRemove(i)}
              >
                <XIcon />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Add files (uploaded at once) and links to a list of attachments. */
export function AttachmentsField({
  value,
  onChange,
  upload,
  hrefFor,
  labels,
}: {
  value: AttachmentItem[];
  onChange: (value: AttachmentItem[]) => void;
  upload: (file: File) => Promise<{ key: string }>;
  hrefFor: (key: string) => string | undefined;
  labels: {
    addFile: string;
    uploading: string;
    uploadFailed: string;
    link: string;
    addLink: string;
    badLink: string;
    remove: (name: string) => string;
  };
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const linkId = useId();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError(undefined);
    try {
      const added: AttachmentItem[] = [];
      for (const file of files)
        added.push({ kind: "file", name: file.name, type: file.type, ...(await upload(file)) });
      onChange([...value, ...added]);
    } catch {
      setError(labels.uploadFailed);
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const addLink = () => {
    const url = link.trim();
    if (!/^https?:\/\/\S+\.\S+/.test(url)) return setError(labels.badLink);
    setError(undefined);
    onChange([...value, { kind: "link", url }]);
    setLink("");
  };

  return (
    <div className="flex flex-col gap-2">
      <AttachmentList
        items={value}
        hrefFor={hrefFor}
        onRemove={(i) => onChange(value.filter((_, j) => j !== i))}
        removeLabel={labels.remove}
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => void addFiles(e.target.files)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <PaperclipIcon data-icon="inline-start" />
          {busy ? labels.uploading : labels.addFile}
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <label htmlFor={linkId} className="sr-only">
            {labels.link}
          </label>
          <Input
            id={linkId}
            type="url"
            inputMode="url"
            dir="ltr"
            placeholder="https://"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addLink();
              }
            }}
            className="min-w-0 flex-1"
          />
          <Button type="button" variant="outline" size="sm" onClick={addLink}>
            <LinkIcon data-icon="inline-start" />
            {labels.addLink}
          </Button>
        </div>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
