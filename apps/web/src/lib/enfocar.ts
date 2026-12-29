// Al pasar al paso de escribir un código, el cursor queda en el campo. Se usa como `ref`: React la llama una sola vez, cuando
// el campo aparece. Va fuera del componente para que no se repita (y robe el foco) cada vez que se vuelve a dibujar.
export const enfocar = (campo: HTMLInputElement | null) => { campo?.focus(); };
