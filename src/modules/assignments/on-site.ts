import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

import type { OperationRules } from '../settings/operation-rules';
import { distanceMeters } from './geo';

interface Site {
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
}

interface Reading {
  latitude?: number;
  longitude?: number;
  accuracy?: number;
}

/** Exige que la lectura GPS esté dentro del radio del proyecto y devuelve la distancia en metros. */
export function assertOnSite(site: Site, reading: Reading, rules: OperationRules): number {
  if (site.latitude === null || site.longitude === null) {
    throw new ConflictException('El proyecto no tiene ubicación definida');
  }
  const { latitude, longitude, accuracy } = reading;
  if (latitude === undefined || longitude === undefined || accuracy === undefined) {
    throw new BadRequestException('Activa la ubicación del dispositivo para continuar');
  }
  if (accuracy > rules.maxGpsErrorM) {
    throw new ForbiddenException('La señal GPS es muy imprecisa. Inténtalo de nuevo al aire libre');
  }
  const distance = Math.round(distanceMeters(site.latitude, site.longitude, latitude, longitude));
  if (distance > site.radiusMeters) {
    throw new ForbiddenException(`Estás a ${distance} m del proyecto; debes estar a menos de ${site.radiusMeters} m`);
  }
  return distance;
}
