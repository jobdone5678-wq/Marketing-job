import rawCountries from '../profile-countries.json';

export interface CountryOption {
  code: string;
  name: string;
  flag: string;
  region: string;
}

export const COUNTRIES: CountryOption[] = rawCountries as CountryOption[];

export const POPULAR_COUNTRY_CODES = ['us', 'in', 'gb', 'ca', 'au', 'de', 'sg', 'ae'];
export const LOCATION_STARTING_COUNTRIES = ['us', 'in', 'gb', 'ca', 'au', 'de', 'sg', 'ae'];
