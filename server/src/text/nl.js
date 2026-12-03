import Names from '../../../www/js/names.js';
import '../../../www/js/names/nl.js';

const name = seed => Names.text(seed, 'nl');
const num = n => n.toLocaleString('nl-NL');
const tier = ['Brons', 'Zilver', 'Goud', 'Diamant'];
const place = v => 'Je eindigde op plek ' + v.rank + ' van ' + v.size + ' in de ' + tier[v.tier] + 'liga';

export default {
  invite: v => ['Uitnodiging voor een tafel', name(v.seed) + ' heeft je uitgenodigd voor een tafel.'],
  req: v => ['Vriendschapsverzoek', name(v.seed) + ' heeft je een vriendschapsverzoek gestuurd.'],
  accept: v => ['Nieuwe vriend', name(v.seed) + ' heeft je vriendschapsverzoek geaccepteerd.'],
  dm: v => ['Nieuw bericht', name(v.seed) + ' heeft je een bericht gestuurd.'],
  daily: v => ['Dagelijkse bonus', 'Je dagelijkse bonus van ' + num(v.n) + ' fiches staat klaar.'],
  week: v => ['Weekranglijst', 'Vorige week won je ' + num(v.won) + ' fiches en eindigde je op plek ' + v.rank + '.'],
  league: v => ['Weekcompetitie', place(v) + '.'],
  leaguePrize: v => ['Weekcompetitie', place(v) + ' en won ' + num(v.prize) + ' fiches.']
};
