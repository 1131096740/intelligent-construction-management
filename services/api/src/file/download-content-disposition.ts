export function fileContentDisposition(fileName: string, disposition: "attachment" | "inline" = "attachment") {
  const encodedName = encodeURIComponent(fileName).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename*=UTF-8''${encodedName}`;
}
