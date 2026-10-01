/**
 * Bill-version natural keys. IGA's print-version name ('HB1032.02.COMH': type, number, print
 * number, stage) is documented as stable; Open States version ids regenerate and Indiana version
 * dates are empty, so the print name is the key whenever a PDF link carries one.
 */

const IGA_PRINT_VERSION_PATTERN = /^([A-Z]{2,3}\d{4})\.(\d{2})\.([A-Z]{4})$/i;
const PDF_EXTENSION = /\.pdf$/i;

/** A parsed IGA print-version name. */
export interface IgaPrintVersion {
  /** 'HB1032.02.COMH' */
  readonly name: string;
  /** 2 */
  readonly printNumber: number;
}

/** Basename without '.pdf' when it matches {TYPE}{NNNN}.{NN}.{STAGE} ('HB1032.02.COMH'); null otherwise. */
export function parseIgaPrintVersion(url: string): IgaPrintVersion | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const basename = pathname.split('/').at(-1) ?? '';
  if (!PDF_EXTENSION.test(basename)) {
    return null;
  }
  const name = basename.replace(PDF_EXTENSION, '');
  const match = IGA_PRINT_VERSION_PATTERN.exec(name);
  const printNumberText = match?.[2];
  if (printNumberText === undefined) {
    return null;
  }
  return { name: name.toUpperCase(), printNumber: Number(printNumberText) };
}
