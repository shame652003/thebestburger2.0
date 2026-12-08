export const CODIGO_PREFIX_WORD = 'FOODFEST';
export const CODIGO_PREFIJO = 'FOODFEST-';
export const CODIGO_SUFFIX_REGEX = /^[A-Z0-9]{2,8}-[A-Z0-9]{2,8}$/;

export type CodigoValidationStatus = 'idle' | 'hint' | 'missing-hyphen' | 'invalid-format' | 'valid';

export interface CodigoValidationResult {
  status: CodigoValidationStatus;
  isValid: boolean;
  message: string | null;
}

/**
 * Normaliza el texto ingresado para el sufijo del código (sin el prefijo FOODFEST-).
 * Si el usuario pega "FOODFEST-23B7-GA2" o "FOODFEST23B7GA2", recorta el prefijo.
 */
export const cleanCodigoSuffixInput = (raw: string): string => {
  let v = raw.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (v.startsWith(CODIGO_PREFIJO)) {
    v = v.slice(CODIGO_PREFIJO.length);
  } else if (v.startsWith(CODIGO_PREFIX_WORD) && v.length > CODIGO_PREFIX_WORD.length) {
    v = v.slice(CODIGO_PREFIX_WORD.length);
  }
  return v;
};

/**
 * Valida en tiempo real que el código tenga exactamente 2 guiones en total
 * (1 en el prefijo FOODFEST- y 1 separando los dos bloques del sufijo).
 */
export const getCodigoValidation = (raw: string, touched: boolean): CodigoValidationResult => {
  const clean = raw.trim().toUpperCase();
  if (!clean) {
    return { status: 'idle', isValid: false, message: null };
  }

  const hyphenCount = (clean.match(/-/g) || []).length;

  // Falta el segundo guion (el primero ya viene en FOODFEST-)
  if (hyphenCount === 0) {
    if (clean.length >= 5 || touched) {
      return {
        status: 'missing-hyphen',
        isValid: false,
        message:
          '¡Falta el guion (-)! Todo código tiene dos guiones (ej: FOODFEST-23B7-GA2). Separa los dos bloques con "-".',
      };
    }
    return {
      status: 'hint',
      isValid: false,
      message: 'Recuerda colocar el guion (-) después del primer bloque (ej: 23B7-GA2).',
    };
  }

  // Más de un guion en el sufijo (serían 3 o más guiones en el código completo)
  if (hyphenCount > 1 || clean.startsWith('-')) {
    return {
      status: 'invalid-format',
      isValid: false,
      message: 'Solo debe haber un guion después de FOODFEST- (2 guiones en total, ej: FOODFEST-23B7-GA2).',
    };
  }

  // Tiene el guion, esperando los caracteres del segundo bloque
  if (clean.endsWith('-')) {
    if (touched) {
      return {
        status: 'invalid-format',
        isValid: false,
        message: 'Completa el segundo bloque después del guion (ej: FOODFEST-23B7-GA2).',
      };
    }
    return {
      status: 'hint',
      isValid: false,
      message: 'Ahora ingresa los últimos caracteres después del guion (ej: GA2).',
    };
  }

  if (!CODIGO_SUFFIX_REGEX.test(clean)) {
    if (touched || clean.length >= 8) {
      return {
        status: 'invalid-format',
        isValid: false,
        message:
          'Formato inválido. Todo código debe tener dos guiones y dos bloques alfanuméricos (ej: FOODFEST-23B7-GA2).',
      };
    }
    return {
      status: 'hint',
      isValid: false,
      message: 'Sigue escribiendo el segundo bloque después del guion (ej: 23B7-GA2).',
    };
  }

  return {
    status: 'valid',
    isValid: true,
    message: `Formato correcto (2 guiones): FOODFEST-${clean}`,
  };
};
