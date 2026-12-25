// The devices of the record of tested devices, by model: what each one is, and when it was first
// sold. The public list of tested devices groups by the kind, and its age rule needs the date.

/** A model's kind. The public list leaves test machines out. */
export type DeviceKind = 'phone' | 'tablet' | 'computer' | 'test machine';

export interface DeviceModel {
	kind: DeviceKind;
	/** The month of the first sale in any country, as `YYYY-MM`, when it is known. */
	firstSold?: string;
	/** The page that gives the date. */
	source?: string;
}

/** A model of which Wikipedia's `page` gives the date. */
const model = (kind: DeviceKind, firstSold: string, page: string): DeviceModel => ({
	kind,
	firstSold,
	source: `https://en.wikipedia.org/wiki/${page}`,
});

/**
 * Each model by its name in the record, without the maker's code in brackets. A machine whose model
 * nobody knows has no date. A cloud's Windows computers have no GPU, so they are test machines.
 */
export const DEVICE_MODELS: Readonly<Record<string, DeviceModel>> = {
	'Galaxy M32 5G': {
		kind: 'phone',
		firstSold: '2021-09',
		source: 'https://androidcentral.com/samsung-galaxy-m32-5g-launches-india-take-oneplus-nord-ce',
	},
	'Galaxy S20': model('phone', '2020-03', 'Samsung_Galaxy_S20'),
	'Galaxy S23': model('phone', '2023-02', 'Samsung_Galaxy_S23'),
	'Galaxy S24': model('phone', '2024-01', 'Samsung_Galaxy_S24'),
	'Galaxy S24+': model('phone', '2024-01', 'Samsung_Galaxy_S24'),
	'Galaxy S24 Ultra': model('phone', '2024-01', 'Samsung_Galaxy_S24'),
	'Galaxy S25': model('phone', '2025-02', 'Samsung_Galaxy_S25'),
	'Galaxy Tab A9+': model('tablet', '2023-10', 'Samsung_Galaxy_Tab_A9'),
	'Galaxy Tab S8': model('tablet', '2022-02', 'Samsung_Galaxy_Tab_S8'),
	'Galaxy Tab S10 Plus': {
		kind: 'tablet',
		firstSold: '2024-10',
		source: 'https://news.samsung.com/global/galaxy-tab-s10-series',
	},
	'Galaxy Tab S11': model('tablet', '2025-09', 'Samsung_Galaxy_Tab_S11'),
	'HONOR X9a 5G': {
		kind: 'phone',
		firstSold: '2023-01',
		source: 'https://www.honor.com/global/news/honor-x9a-honor-x7a-launch/',
	},
	'Huawei Nova 11 SE': {
		kind: 'phone',
		firstSold: '2023-11',
		source: 'https://www.lowyat.net/2023/310165/huawei-nova-11-se-launches-china/',
	},
	'iPad (10th generation)': model('tablet', '2022-10', 'IPad_(10th_generation)'),
	'iPad Air 6': model('tablet', '2024-05', 'IPad_Air_(6th_generation)'),
	'iPad Pro 11-inch (2018)': model('tablet', '2018-11', 'IPad_Pro_(3rd_generation)'),
	'iPad Pro 13-inch (2025)': model('tablet', '2025-10', 'IPad_Pro_(8th_generation)'),
	'iPhone 13': model('phone', '2021-09', 'IPhone_13'),
	'iPhone 14': model('phone', '2022-09', 'IPhone_14'),
	'iPhone 15': model('phone', '2023-09', 'IPhone_15'),
	'iPhone 16': model('phone', '2024-09', 'IPhone_16'),
	'iPhone 16 Pro': model('phone', '2024-09', 'IPhone_16_Pro'),
	'iPhone 17': model('phone', '2025-09', 'IPhone_17'),
	'iPhone 17 Pro Max': model('phone', '2025-09', 'IPhone_17_Pro'),
	'iPhone 18 Pro': model('phone', '2026-09', 'IPhone_18_Pro'),
	'MacBook Pro (M3 Max)': model('computer', '2023-11', 'MacBook_Pro_(Apple_silicon)'),
	'MacBook Pro (M5 Max)': model('computer', '2026-03', 'MacBook_Pro_(Apple_silicon)'),
	'Oppo Reno8': {
		kind: 'phone',
		firstSold: '2022-06',
		source: 'https://www.techadvisor.com/news/mobile-phone/oppo-reno-8-3815010/',
	},
	'OnePlus Nord CE 3': {
		kind: 'phone',
		firstSold: '2023-08',
		source:
			'https://www.gizmochina.com/2023/08/01/oneplus-nord-ce-3-5g-first-sale-date-for-india-officially-confirmed/',
	},
	'Oppo A96': {
		kind: 'phone',
		firstSold: '2022-03',
		source: 'https://gadgets.beebom.com/mobile/oppo-a96',
	},
	'Pixel 6': model('phone', '2021-10', 'Pixel_6'),
	'Pixel 7': model('phone', '2022-10', 'Pixel_7'),
	'Pixel 8': model('phone', '2023-10', 'Pixel_8'),
	'Pixel 9': model('phone', '2024-08', 'Pixel_9'),
	'Pixel 10': model('phone', '2025-08', 'Pixel_10'),
	'Pixel 11': model('phone', '2026-08', 'Pixel_11'),
	'Redmi Note 13 4G': model('phone', '2024-01', 'Redmi_Note_13'),
	'Vivo T1 5G': {
		kind: 'phone',
		firstSold: '2022-02',
		source:
			'https://www.techradar.com/news/vivo-t1-5g-goes-on-sale-for-the-first-time-today-in-india',
	},
	Mac: { kind: 'computer' },
	'Windows PC': { kind: 'test machine' },
	'a Docker container on a Mac (Apple M5 Max)': { kind: 'test machine' },
	"CI's Linux machines": { kind: 'test machine' },
	"CI's Mac machines": { kind: 'test machine' },
};
