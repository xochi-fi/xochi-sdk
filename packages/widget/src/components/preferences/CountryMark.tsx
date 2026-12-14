/** A country's round flag, or, without artwork, its two-letter code in the same circle. */
export function CountryMark({ country, flag }: { country: string; flag?: string | undefined }) {
  return flag ? (
    <img
      className="prefs-flag"
      src={flag}
      alt=""
      width={24}
      height={24}
      loading="lazy"
      decoding="async"
    />
  ) : (
    <span className="prefs-flag prefs-flag--code" aria-hidden="true">
      {country}
    </span>
  );
}
