'use strict';

// দেশের তালিকা। নতুন দেশ যোগ করতে চাইলে এখানে এক লাইন যোগ করুন।
// code = ২ অক্ষরের কোড, bn = বাংলা নাম, en = ইংরেজি নাম
const COUNTRIES = [
  { code: 'BD', bn: 'বাংলাদেশ', en: 'Bangladesh' },
  { code: 'IN', bn: 'ভারত', en: 'India' },
  { code: 'PK', bn: 'পাকিস্তান', en: 'Pakistan' },
  { code: 'NP', bn: 'নেপাল', en: 'Nepal' },
  { code: 'LK', bn: 'শ্রীলঙ্কা', en: 'Sri Lanka' },
  { code: 'BT', bn: 'ভুটান', en: 'Bhutan' },
  { code: 'MV', bn: 'মালদ্বীপ', en: 'Maldives' },
  { code: 'AE', bn: 'সংযুক্ত আরব আমিরাত', en: 'United Arab Emirates' },
  { code: 'SA', bn: 'সৌদি আরব', en: 'Saudi Arabia' },
  { code: 'QA', bn: 'কাতার', en: 'Qatar' },
  { code: 'KW', bn: 'কুয়েত', en: 'Kuwait' },
  { code: 'OM', bn: 'ওমান', en: 'Oman' },
  { code: 'BH', bn: 'বাহরাইন', en: 'Bahrain' },
  { code: 'MY', bn: 'মালয়েশিয়া', en: 'Malaysia' },
  { code: 'SG', bn: 'সিঙ্গাপুর', en: 'Singapore' },
  { code: 'ID', bn: 'ইন্দোনেশিয়া', en: 'Indonesia' },
  { code: 'TH', bn: 'থাইল্যান্ড', en: 'Thailand' },
  { code: 'JP', bn: 'জাপান', en: 'Japan' },
  { code: 'KR', bn: 'দক্ষিণ কোরিয়া', en: 'South Korea' },
  { code: 'CN', bn: 'চীন', en: 'China' },
  { code: 'US', bn: 'যুক্তরাষ্ট্র', en: 'United States' },
  { code: 'CA', bn: 'কানাডা', en: 'Canada' },
  { code: 'GB', bn: 'যুক্তরাজ্য', en: 'United Kingdom' },
  { code: 'AU', bn: 'অস্ট্রেলিয়া', en: 'Australia' },
  { code: 'DE', bn: 'জার্মানি', en: 'Germany' },
  { code: 'FR', bn: 'ফ্রান্স', en: 'France' },
  { code: 'IT', bn: 'ইতালি', en: 'Italy' },
  { code: 'ES', bn: 'স্পেন', en: 'Spain' },
  { code: 'NL', bn: 'নেদারল্যান্ডস', en: 'Netherlands' },
  { code: 'SE', bn: 'সুইডেন', en: 'Sweden' },
  { code: 'IE', bn: 'আয়ারল্যান্ড', en: 'Ireland' },
  { code: 'TR', bn: 'তুরস্ক', en: 'Turkey' },
  { code: 'EG', bn: 'মিশর', en: 'Egypt' },
  { code: 'ZA', bn: 'দক্ষিণ আফ্রিকা', en: 'South Africa' },
  { code: 'NG', bn: 'নাইজেরিয়া', en: 'Nigeria' },
  { code: 'BR', bn: 'ব্রাজিল', en: 'Brazil' },
  { code: 'RU', bn: 'রাশিয়া', en: 'Russia' },
  { code: 'OTHER', bn: 'অন্য দেশ', en: 'Other' },
];

const COUNTRY_CODES = new Set(COUNTRIES.map((c) => c.code));

module.exports = { COUNTRIES, COUNTRY_CODES };
