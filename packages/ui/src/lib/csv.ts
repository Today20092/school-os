type Cell = string | number | null | undefined;

// A text cell starting with one of these runs as a formula in Excel and Sheets (CSV injection).
const formula = /^[=+\-@\t\r]/;

/** Rows as CSV: every cell quoted, text that a spreadsheet would run as a formula prefixed with '. */
export function toCsv(rows: Cell[][]) {
  const cell = (v: Cell) => {
    const text = typeof v === "string" && formula.test(v) ? `'${v}` : String(v ?? "");
    return `"${text.replaceAll('"', '""')}"`;
  };
  return rows.map((row) => row.map(cell).join(",")).join("\r\n");
}

/** Saves text as a CSV file in the browser's downloads. */
export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
