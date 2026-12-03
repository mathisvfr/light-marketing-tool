-- 039: Light is sinds 1 december 2026 lid van de NBBU (niet meer ABU).
--
-- brand_settings gaat mee in elke AI-generatie (claude.js loadBrandContext).
-- Twee rijen noemden nog "ABU CAO (Fase A/B)". Alleen die zinsdelen worden
-- vervangen; de rest van de tekst (eventueel aangepast via Merk instellingen)
-- blijft staan. Idempotent: na de eerste run matcht de WHERE niet meer.
-- Zelfde tekst als seedBrand.js.

BEGIN;

UPDATE brand_settings
   SET value = replace(value,
                       'Eerlijk loon conform ABU CAO (Fase A/B),',
                       'Eerlijk loon conform de NBBU-cao,'),
       updated_at = now()
 WHERE key = 'aanbod_werknemers'
   AND value LIKE '%Eerlijk loon conform ABU CAO (Fase A/B),%';

UPDATE brand_settings
   SET value = replace(value,
                       'SNA-gecertificeerd. ABU CAO, betaaltermijn 14 dagen.',
                       'SNA-gecertificeerd. Lid van de NBBU, werkt conform de NBBU-cao. Betaaltermijn 14 dagen.'),
       updated_at = now()
 WHERE key = 'aanbod_opdrachtgevers'
   AND value LIKE '%SNA-gecertificeerd. ABU CAO, betaaltermijn 14 dagen.%';

-- Verwacht: 0 rijen.
SELECT key, value FROM brand_settings WHERE value ~ '\mABU\M' OR value ~* 'fase [AB]\M';

COMMIT;
