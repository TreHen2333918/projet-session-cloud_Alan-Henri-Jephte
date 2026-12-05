/**
 * pick-files.ts - Ouvre le sélecteur de fichiers du navigateur (tous les navigateurs, téléphones
 * compris) et rend les fichiers choisis ; un tableau vide si la personne annule.
 */
type PickOptions = { accept?: string; multiple?: boolean };

let pickerOverride: ((options: PickOptions) => Promise<File[]>) | null = null;

/** Pour les tests : remplace le sélecteur du navigateur (null pour le rétablir). */
export function setFilePicker(fn: ((options: PickOptions) => Promise<File[]>) | null): void {
  pickerOverride = fn;
}

export function pickFiles(options: PickOptions = {}): Promise<File[]> {
  if (pickerOverride) return pickerOverride(options);
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    if (options.accept) input.accept = options.accept;
    input.multiple = !!options.multiple;
    input.style.display = "none";
    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => finish(Array.from(input.files || [])));
    input.addEventListener("cancel", () => finish([]));
    document.body.appendChild(input);
    input.click();
  });
}
