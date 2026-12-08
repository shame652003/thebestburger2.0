import { Restaurante } from '../types';

/**
 * Ponderación oficial del ranking (70% Calidad + 30% Volumen de Votos).
 * La escala total es de 0 a 100 puntos (hasta 70 pts por estrellas y hasta 30 pts por volumen).
 */
export const QUALITY_WEIGHT_POINTS = 70;
export const VOLUME_WEIGHT_POINTS = 30;

/**
 * Constante de saturación para el componente de volumen: v / (v + K) * 30.
 * - Impide que muestras pequeñas (12-15 votos) dominen el podio.
 * - Permite que locales artesanales con alta calificación (~30+ votos) compitan por sabor.
 * - Nunca se desborda aunque un restaurante supere los 100 o 300+ votos por lotes de emergencia.
 */
export const VOLUME_SATURATION_K = 10;

/**
 * Campos opcionales de solo lectura que pueden existir en documentos de restaurantes
 * para la cascada de desempate en memoria (sin alterar la estructura de Firestore).
 */
export interface RestauranteRankingMetrics {
  votos5Estrellas?: number;
  cincoEstrellasCount?: number;
  fiveStarVotes?: number;
  promedioSabor?: number;
  saborCarnePromedio?: number;
  promedioSaborCarne?: number;
  criteriosPromedio?: {
    saborCarne?: number;
  };
}

export type RestauranteWithOptionalMetrics = Restaurante & RestauranteRankingMetrics;

export interface RankedRestaurante extends Restaurante {
  scoreRanking: number;
  scoreStars: number;
  qualityPoints: number;
  volumePoints: number;
}

const getSafeNumber = (value: unknown): number => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const getFiveStarVotes = (restaurante: RestauranteWithOptionalMetrics): number => {
  return getSafeNumber(
    restaurante.votos5Estrellas ??
      restaurante.cincoEstrellasCount ??
      restaurante.fiveStarVotes ??
      0
  );
};

const getSaborPromedio = (restaurante: RestauranteWithOptionalMetrics): number => {
  return getSafeNumber(
    restaurante.promedioSabor ??
      restaurante.saborCarnePromedio ??
      restaurante.promedioSaborCarne ??
      restaurante.criteriosPromedio?.saborCarne ??
      0
  );
};

/**
 * Calcula el puntaje híbrido 70/30 en escala de 0 a 100 puntos:
 * - 70% Calidad: (R / 5) * 70 (máximo 70.00 pts)
 * - 30% Votos válidos (saturación asintótica): (v / (v + K)) * 30 (máximo < 30.00 pts)
 *
 * Si el restaurante tiene 0 votos, retorna 0 en todo.
 */
export const calculateHybridScore = (
  votosCount: number,
  promedioRating: number,
  saturationK: number = VOLUME_SATURATION_K
): { scoreRanking: number; scoreStars: number; qualityPoints: number; volumePoints: number } => {
  const v = Math.max(0, getSafeNumber(votosCount));
  if (v === 0) {
    return { scoreRanking: 0, scoreStars: 0, qualityPoints: 0, volumePoints: 0 };
  }

  const R = Math.min(5, Math.max(0, getSafeNumber(promedioRating)));
  const K = Math.max(1, getSafeNumber(saturationK));

  const qualityPoints = (R / 5) * QUALITY_WEIGHT_POINTS;
  const volumePoints = (v / (v + K)) * VOLUME_WEIGHT_POINTS;
  const scoreRanking = qualityPoints + volumePoints;

  return {
    scoreRanking,
    scoreStars: scoreRanking / 20,
    qualityPoints,
    volumePoints,
  };
};

/**
 * Comparador estricto para ordenar restaurantes de mayor a menor por scoreRanking
 * y aplicar la cascada de desempate:
 * 1) Mayor cantidad de votos (v)
 * 2) Mayor cantidad de votos de 5 estrellas (si disponible en el documento)
 * 3) Mayor promedio en Sabor & Punto (si disponible en el documento)
 */
export const compareRankedRestaurantes = (
  a: RankedRestaurante,
  b: RankedRestaurante
): number => {
  // Si alguno está descalificado (en vistas de administración), mantenerlo al final
  if (Boolean(a.descalificado) !== Boolean(b.descalificado)) {
    return a.descalificado ? 1 : -1;
  }

  // Criterio principal: scoreRanking descendente (tolerancia mínima contra ruido de punto flotante)
  const scoreDiff = b.scoreRanking - a.scoreRanking;
  if (Math.abs(scoreDiff) > 1e-9) {
    return scoreDiff;
  }

  // Desempate 1: Mayor cantidad de votos (v)
  const votesDiff = getSafeNumber(b.votosCount) - getSafeNumber(a.votosCount);
  if (votesDiff !== 0) {
    return votesDiff;
  }

  // Desempate 2: Mayor cantidad de votos de 5 estrellas (si disponible)
  const fiveStarDiff =
    getFiveStarVotes(b as RestauranteWithOptionalMetrics) -
    getFiveStarVotes(a as RestauranteWithOptionalMetrics);
  if (fiveStarDiff !== 0) {
    return fiveStarDiff;
  }

  // Desempate 3: Mayor promedio en el criterio Sabor & Punto (si disponible)
  const saborDiff =
    getSaborPromedio(b as RestauranteWithOptionalMetrics) -
    getSaborPromedio(a as RestauranteWithOptionalMetrics);
  if (Math.abs(saborDiff) > 1e-9) {
    return saborDiff;
  }

  return 0;
};

/**
 * Calcula scoreRanking (0-100 pts) en memoria y ordena la lista de restaurantes sin mutar entradas.
 */
export const rankRestaurantes = (
  restaurantes: Restaurante[],
  options: { excludeDisqualified?: boolean; saturationK?: number } = {}
): RankedRestaurante[] => {
  const { excludeDisqualified = false, saturationK = VOLUME_SATURATION_K } = options;

  const source = excludeDisqualified
    ? restaurantes.filter((r) => !r.descalificado)
    : [...restaurantes];

  const enriched: RankedRestaurante[] = source.map((r) => {
    const { scoreRanking, scoreStars, qualityPoints, volumePoints } = calculateHybridScore(
      r.votosCount,
      r.promedioRating,
      saturationK
    );
    return {
      ...r,
      scoreRanking,
      scoreStars,
      qualityPoints,
      volumePoints,
    };
  });

  return enriched.sort(compareRankedRestaurantes);
};
