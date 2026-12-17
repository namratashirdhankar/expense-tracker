// Picks a category from the merchant alone (its display name, the bank's raw text and any UPI ID), never from the
// rest of an email: alert footers mention "credit card", "mobile banking" and offers, which made every card alert
// look like a bill. Groups map onto whatever categories the user actually has, by name.

type Group = 'food' | 'groceries' | 'transport' | 'fuel' | 'travel' | 'shopping' | 'bills' | 'rent' | 'entertainment'
  | 'health' | 'investment' | 'education' | 'personal' | 'salary' | 'refund';

const MERCHANTS: [Group, RegExp][] = [
  ['groceries', /blinkit|grofers|zepto|instamart|bigbasket|big basket|\bbb\s?now|dmart|d mart|avenue supermarts|jiomart|reliance (?:fresh|smart|retail)|more retail|more supermarket|spencer|nature'?s basket|milkbasket|country delight|licious|freshtohome|kirana|supermarket|grocer|vegetable|sabzi|fruits?\b|dairy|milk\b/],
  ['food', /swiggy|zomato|eatsure|eat ?club|box8|faasos|rebel foods|domino|pizza|kfc|mcdonald|burger|subway|starbucks|chaayos|chai ?point|third wave|blue tokai|cafe|coffee|haldiram|barbeque|bbq|biryani|restaurant|dhaba|bakery|bakers|sweets|tea ?stall|canteen|food|kitchen|dining|eatery|\bhotel\b/],
  ['fuel', /petrol|diesel|fuel|hpcl|hindustan petroleum|bpcl|bharat petroleum|iocl|indian ?oil|\bshell\b|nayara|reliance bp|jio-?bp|filling station|service station/],
  ['transport', /uber|\bola\b|olacabs|ani technologies|rapido|namma ?yatri|blusmart|yulu|bounce|metro|bmrcl|dmrc|mmrc|fastag|\btoll\b|parking|auto ?rickshaw|\bcab\b|taxi/],
  ['travel', /irctc|indian railways|redbus|abhibus|makemytrip|make my trip|goibibo|cleartrip|yatra|ixigo|easemytrip|booking\.com|agoda|airbnb|\boyo\b|indigo|interglobe|air ?india|vistara|akasa|spicejet|airlines|airways|airport|hotel booking/],
  ['shopping', /amazon(?! ?pay ?(?:bill|recharge))|amzn|flipkart|myntra|ajio|meesho|nykaa|tata ?cliq|croma|reliance digital|vijay sales|decathlon|ikea|lenskart|firstcry|h ?& ?m\b|zara|uniqlo|westside|\btrent\b|pantaloons|lifestyle|shoppers stop|max fashion|snapdeal|shopsy|apple store|\bmall\b|\bstore\b|\bmart\b|retail|fashion|footwear|electronics/],
  ['bills', /airtel|jio(?!mart|cinema|hotstar)|vodafone|\bvi\b|bsnl|act fibernet|hathway|tata ?play|tata ?sky|dish ?tv|d2h|electricity|bescom|msedcl|mahadiscom|tneb|tangedco|kseb|bses|tata power|adani (?:electricity|energy)|torrent power|cesc|mahanagar gas|\bigl\b|indraprastha gas|gujarat gas|indane|bharat ?gas|hp ?gas|water (?:board|bill)|broadband|recharge|postpaid|bill ?pay|bbps|billdesk|\bcred\b|cred club|dreamplug|\blic\b|life insurance|insurance|policybazaar|acko|digit insurance|maintenance|society/],
  ['rent', /\brent\b|nobroker|nestaway|housing\.com|landlord|\bpg\b|paying guest/],
  ['entertainment', /openai|chatgpt|anthropic|claude\.ai|github|notion|canva|adobe|microsoft|subscr|netflix|spotify|hotstar|disney|prime ?video|amazon prime|youtube|jiocinema|sonyliv|zee5|apple\.com|itunes|google ?play|bookmyshow|book my show|pvr|inox|cinepolis|steam|playstation|xbox|gaming|wonderla|imagica/],
  ['health', /apollo|pharmeasy|1mg|tata 1mg|netmeds|medplus|practo|cult\.?fit|curefit|hospital|clinic|diagnostic|pathology|lal ?path|thyrocare|pharmacy|chemist|medical|dental|doctor|health/],
  ['investment', /mf utilities|\bmfu\b|zerodha|groww|upstox|kuvera|indmoney|angel ?one|angel broking|paytm money|smallcase|coin by zerodha|mutual fund|\bmf\b|\bsip\b|\bnps\b|\bppf\b|bse star|\bnse\b|\bcams\b|kfintech|karvy|icclzerodha|nippon|hdfc amc|sbi mf|axis mf|mirae|parag parikh|ppfas/],
  ['education', /udemy|coursera|byju|unacademy|upgrad|simplilearn|scaler|great learning|school|college|university|tuition|coaching|academy|books?\b|stationery/],
  ['personal', /salon|\bspa\b|barber|parlou?r|urban ?company|urbanclap|gym|fitness|laundry|dry ?clean/],
];

// Category names (lower case) tried in order for each group; the first one the user has wins.
const PREFERRED: Record<Group, string[]> = {
  food: ['food', 'food & dining', 'dining', 'eating out', 'restaurants', 'food and dining'],
  groceries: ['groceries', 'grocery', 'household', 'food'],
  transport: ['transport', 'transportation', 'commute', 'travel', 'cab'],
  fuel: ['fuel', 'petrol', 'transport', 'transportation', 'travel', 'vehicle'],
  travel: ['travel', 'trips', 'holiday', 'transport'],
  shopping: ['shopping'],
  bills: ['bills', 'bills & utilities', 'utilities', 'bills and utilities', 'recharge'],
  rent: ['rent', 'housing', 'home', 'bills'],
  entertainment: ['subscriptions', 'subscription', 'entertainment', 'movies', 'fun', 'bills'],
  health: ['health', 'medical', 'healthcare', 'pharmacy', 'fitness'],
  investment: ['investment', 'investments', 'savings', 'sip'],
  education: ['education', 'learning', 'books'],
  personal: ['personal care', 'personal', 'self care', 'grooming', 'fitness'],
  salary: ['salary', 'income', 'pay'],
  refund: ['refund', 'refunds', 'cashback'],
};

export function merchantGroup(merchant: string | null | undefined, raw: string | null | undefined, type: string): Group | null {
  const text = `${merchant || ''} ${raw || ''}`.toLowerCase().replace(/\s+/g, ' ');
  if (type === 'INCOME') {
    if (/salary|payroll|\bsal\b/.test(text)) return 'salary';
    if (/refund|reversal|cashback/.test(text)) return 'refund';
    return null;
  }
  for (const [group, pattern] of MERCHANTS) if (pattern.test(text)) return group;
  return null;
}

export type CategoryChoice = { id: string; name: string; kind?: string | null };

/** The user's category for this merchant, or null when nothing fits (the item then waits in Review uncategorized). */
export function categoryForMerchant(categories: CategoryChoice[], merchant: string | null | undefined, raw: string | null | undefined, type: string) {
  const group = merchantGroup(merchant, raw, type);
  if (!group) return null;
  const kind = type === 'INCOME' ? 'income' : 'expense';
  const usable = categories.filter(c => !c.kind || c.kind === kind);
  const byName = new Map(usable.map(c => [c.name.trim().toLowerCase(), c]));
  for (const name of PREFERRED[group]) {
    const found = byName.get(name);
    if (found) return found;
  }
  return null;
}
