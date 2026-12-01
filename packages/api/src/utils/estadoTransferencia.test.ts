import { interpretarEstadoTransferencia } from '../utils/kushki';

// "NOT_AUTHORIZED" contiene "AUTHORIZED": lo rechazado se decide primero para que nunca se acredite dinero por un rechazo.
describe('interpretarEstadoTransferencia', () => {
  it.each(['APPROVED', 'AUTHORIZED', 'approved', 'OK', 'SUCCESS', 'Aprobado'])('%s se toma como aprobado', (e) => {
    expect(interpretarEstadoTransferencia(e)).toBe('aprobada');
  });
  it.each(['NOT_AUTHORIZED', 'UNAUTHORIZED', 'DECLINED', 'DENIED', 'FAILED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'CANCELED', 'Rechazado'])('%s se toma como rechazado', (e) => {
    expect(interpretarEstadoTransferencia(e)).toBe('rechazada');
  });
  it.each(['PENDING', 'INITIALIZED', 'PROCESSING', '', 'TOKEN_CREATED'])('%s sigue pendiente (nunca aprobado)', (e) => {
    expect(interpretarEstadoTransferencia(e)).toBe('pendiente');
  });
});
