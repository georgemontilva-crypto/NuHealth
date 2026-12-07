import { useEffect, useRef } from "react";

type PdfModule = typeof import("./pdf");

/**
 * En pantallas táctiles no se usa la impresión del navegador: en iPhone, con la app abierta desde la
 * pantalla de inicio, no hace nada. Allí se genera un PDF y se abre el menú de compartir.
 */
export const sharesInsteadOfPrinting = () => window.matchMedia("(pointer: coarse)").matches;

/**
 * Devuelve la acción del botón de imprimir. `build` arma el PDF con el módulo ya cargado.
 * El módulo se carga por adelantado para que, al tocar el botón, el menú de compartir se abra
 * en el mismo gesto (los navegadores lo exigen).
 */
export function usePrintOrShare(
  build: (pdf: PdfModule) => { blob: Blob; filename: string; title: string },
  /** `pdfAlways`: también en computadora se entrega el PDF (se abre en otra pestaña) en vez de imprimir la pantalla. */
  options: { pdfAlways?: boolean } = {},
) {
  const loaded = useRef<PdfModule | null>(null);
  const share = sharesInsteadOfPrinting();
  const usePdf = share || options.pdfAlways === true;

  useEffect(() => {
    if (!usePdf) return;
    let alive = true;
    void import("./pdf").then((m) => {
      if (alive) loaded.current = m;
    });
    return () => {
      alive = false;
    };
  }, [usePdf]);

  const print = () => {
    if (!usePdf) return window.print();
    const run = (m: PdfModule) => {
      const { blob, filename, title } = build(m);
      m.deliverPdf(blob, filename, title, share);
    };
    if (loaded.current) run(loaded.current);
    else void import("./pdf").then(run);
  };
  return { print, share };
}
