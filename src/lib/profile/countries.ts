import rawCountries from '../profile-countries.json';

export interface CountryOption {
  code: string;
  name: string;
  flag: string;
  region: string;
}

export const COUNTRIES: CountryOption[] = rawCountries as CountryOption[];

export const POPULAR_COUNTRY_CODES = ['al', 'dz', 'ad', 'ao', 'ar', 'am', 'au', 'at'];
export const LOCATION_STARTING_COUNTRIES = ['in', 'af', 'ax', 'al', 'dz', 'as', 'ad', 'ao'];
