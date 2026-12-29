// Quita las barras del final de una dirección ("https://x.com//" → "https://x.com") para poder pegarle una ruta
export function sinBarraFinal(url: string): string {
  let fin = url.length;
  while (fin > 0 && url[fin - 1] === '/') fin -= 1;
  return url.slice(0, fin);
}
