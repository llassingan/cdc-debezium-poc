"""Deterministic data pools for the package generator."""

from .models import PackageStatus, PackageType

# 50+ Indonesian cities. Jakarta repeated 10x for ~17% probability weight.
CITIES = [
    "Jakarta", "Jakarta", "Jakarta", "Jakarta", "Jakarta",
    "Jakarta", "Jakarta", "Jakarta", "Jakarta", "Jakarta",
    "Surabaya", "Bandung", "Medan", "Semarang", "Makassar",
    "Palembang", "Tangerang", "Depok", "Bekasi", "Bogor",
    "Yogyakarta", "Malang", "Surakarta", "Denpasar", "Batam",
    "Pekanbaru", "Balikpapan", "Padang", "Pontianak", "Manado",
    "Banjarmasin", "Samarinda", "Tasikmalaya", "Cirebon", "Serang",
    "Tegal", "Purwokerto", "Jambi", "Bengkulu", "Ambon",
    "Kupang", "Mataram", "Palu", "Kendari", "Gorontalo",
    "Jayapura", "Sorong", "Manokwari", "Bandar Lampung", "Palangkaraya",
    "Kediri", "Madiun", "Probolinggo", "Mojokerto", "Sukabumi",
    "Binjai", "Pematangsiantar", "Tarakan", "Singkawang", "Tanjungpinang",
]

COURIERS = [
    (1, "JNE Express"),
    (2, "J&T Express"),
    (3, "SiCepat Ekspres"),
    (4, "Anteraja"),
    (5, "Pos Indonesia"),
    (6, "TIKI"),
    (7, "Ninja Xpress"),
    (8, "Lion Parcel"),
    (9, "Wahana Prestasi"),
    (10, "Pandu Logistics"),
    (11, "Indah Logistik"),
    (12, "SAP Express"),
    (13, "ID Express"),
    (14, "Paxel"),
    (15, "GoSend"),
    (16, "GrabExpress"),
    (17, "Lalamove"),
    (18, "Borzo"),
    (19, "Sentral Cargo"),
    (20, "DHL Express Indonesia"),
]

STATUS_FLOW = {
    PackageStatus.CREATED: [PackageStatus.PICKED_UP, PackageStatus.FAILED],
    PackageStatus.PICKED_UP: [PackageStatus.IN_TRANSIT, PackageStatus.FAILED],
    PackageStatus.IN_TRANSIT: [
        PackageStatus.OUT_FOR_DELIVERY,
        PackageStatus.FAILED,
        PackageStatus.RETURNED,
    ],
    PackageStatus.OUT_FOR_DELIVERY: [
        PackageStatus.DELIVERED,
        PackageStatus.FAILED,
        PackageStatus.RETURNED,
    ],
    PackageStatus.DELIVERED: [],
    PackageStatus.FAILED: [],
    PackageStatus.RETURNED: [],
}

PACKAGE_TYPE_WEIGHTS = {
    PackageType.DOCUMENT: (50, 500),
    PackageType.SMALL_BOX: (500, 2000),
    PackageType.MEDIUM_BOX: (2000, 10000),
    PackageType.LARGE_BOX: (10000, 30000),
    PackageType.PALLET: (30000, 100000),
}

SENDER_NAMES = [
    "Budi Santoso", "Siti Nurhaliza", "Ahmad Fauzi", "Dewi Lestari",
    "Rudi Hartono", "Lina Marlina", "Hendra Gunawan", "Mega Wati",
    "Agus Salim", "Rina Susanti", "Doni Prasetyo", "Fitri Handayani",
    "Irfan Hakim", "Rini Anggraini", "Dedi Kurniawan", "Putri Ayu",
    "Tono Supriyadi", "Yanti Hermawan", "Rizky Ramadhan", "Nia Kurniasih",
    "Aditya Nugroho", "Maya Puspita", "Bayu Setiawan", "Indah Permata",
    "Eko Wahyudi", "Citra Kirana", "Fajar Sidik", "Wulan Sari",
    "Dimas Ardian", "Ratna Dewi",
]

RECEIVER_NAMES = [
    "Andi Pratama", "Sri Wahyuni", "Bambang Susilo", "Rina Aprilia",
    "Dian Permana", "Tuti Hartati", "Roni Saputra", "Lilis Karlina",
    "Cahyo Nugroho", "Ani Rahmawati", "Ferry Irawan", "Sari Indah",
    "Gilang Ramadhan", "Novi Amalia", "Hadi Sucipto", "Desi Ratnasari",
    "Slamet Riyadi", "Yuni Astuti", "Rangga Mahendra", "Winda Safitri",
    "Riko Hermansyah", "Tari Kurnia", "Iwan Setiawan", "Mira Damayanti",
    "Angga Wirawan", "Bella Safira", "Dika Pratama", "Vina Oktavia",
    "Reza Firmansyah", "Sinta Amelia",
]
