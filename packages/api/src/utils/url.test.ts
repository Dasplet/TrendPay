import { sinBarraFinal } from './url';

describe('sinBarraFinal', () => {
  it.each([
    ['https://api.kushkipagos.com', 'https://api.kushkipagos.com'],
    ['https://api.kushkipagos.com/', 'https://api.kushkipagos.com'],
    ['https://trendpay.com.co///', 'https://trendpay.com.co'],
    ['https://trendpay.com.co/a/b/', 'https://trendpay.com.co/a/b'],
    ['', ''],
    ['///', ''],
  ])('%s → %s', (entrada, salida) => { expect(sinBarraFinal(entrada)).toBe(salida); });
});
