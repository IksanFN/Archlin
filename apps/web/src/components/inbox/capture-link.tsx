// A captured URL may be 2,048 characters, so three lines show where it goes and the link itself keeps the rest.
export function CaptureLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={url} className="line-clamp-3 text-small break-all text-fg underline">
      {url}
    </a>
  );
}
