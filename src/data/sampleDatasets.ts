export interface BundledDatasetSpec {
  id: string;
  name: string;
  subtitle: string;
  primaryFileName: string;
  referenceFileName: string;
  joinKey: string;
  primaryCsv: string;
  referenceCsv: string;
}

export const BUNDLED_DATASETS: BundledDatasetSpec[] = [
  {
    id: 'retail-payments-ledger',
    name: 'Retail Payments & Customer Ledger',
    subtitle: '26 transactions · Cross-table customer status check, entity spend spikes & format drift',
    primaryFileName: 'transactions_q1.csv',
    referenceFileName: 'customers_master.csv',
    joinKey: 'customer_id',
    referenceCsv: `customer_id,customer_name,tier,country,status,credit_limit
CUST-1001,Amina Tariq,Enterprise,PK,Active,5000
CUST-1005,Bilal Mahmood,Gold,AE,Active,3000
CUST-1012,Clara Vance,Standard,UK,Active,1500
CUST-1018,Danish Qureshi,Standard,PK,Active,1200
CUST-1024,Elena Rostova,Gold,DE,Active,3500
CUST-1031,Farhan Siddiqui,Enterprise,US,Active,8000
CUST-1042,Hina Javed,Standard,PK,Inactive,0
CUST-1050,Ibrahim Khan,Gold,AE,Active,4000`,
    primaryCsv: `transaction_id,customer_id,customer_email,order_date,ship_date,quantity,unit_price,total_amount,tier,payment_method,status
TXN-9001,CUST-1001,amina.tariq@atlasretail.pk,2026-01-08,2026-01-10,4,120.00,480.00,Enterprise,Credit Card,Completed
TXN-9002,CUST-1005,bilal.m@gulftrade.ae,2026-01-12,2026-01-14,2,210.00,420.00,Gold,Credit Card,Completed
TXN-9003,CUST-1012,clara.vance@northsea.co.uk,2026-01-15,2026-01-17,1,195.00,195.00,Standard,Bank Transfer,Completed
TXN-9004,CUST-1018,danish.q@indusops.pk,2026-01-19,2026-01-21,2,70.00,140.00,Standard,Credit Card,Completed
TXN-9005,CUST-1018,danish.q@indusops.pk,2026-01-28,2026-01-30,3,50.00,150.00,Standard,credit_card,Completed
TXN-9006,CUST-1024,elena.r@rheinwerk.de,2026-02-02,2026-02-05,5,90.00,450.00,Gold,Credit Card,Completed
TXN-9007,CUST-1031,farhan.s@pacificcloud.us,2026-02-06,2026-02-08,10,140.00,1400.00,Enterprise,Wire,Completed
TXN-9007,CUST-1031,farhan.s@pacificcloud.us,2026-02-06,2026-02-08,10,145.00,1450.00,Enterprise,Wire,Completed
TXN-9008,CUST-1018,danish.q@indusops.pk,02/11/2026,2026-02-13,2,65.00,130.00,Standard,Credit Card,Completed
TXN-9009,CUST-1005,bilal.m@gulftrade.ae,2026-02-14,2026-02-16,3,180.00,540.00,Enterprise,Credit Card,Completed
TXN-9010,CUST-1012,clara.vance@northsea.co.uk,2026-02-18,2026-02-15,2,110.00,220.00,Standard,Bank Transfer,Completed
TXN-9011,CUST-1050,ibrahim.k@crescent.ae,2026-02-20,2026-02-22,4,150.00,600.00,Gold,CREDIT-CARD,Completed
TXN-9012,CUST-1024,elena.r@rheinwerk.de,2026-02-23,2026-02-25,3,120.00,360.00,Gold,Credit Card,Cancelled
TXN-9013,CUST-1001,amina.tariq@atlasretail.pk,2026-02-27,2026-03-01,6,115.00,690.00,Enterprise,Credit Card,Completed
TXN-9014,CUST-1042,hina.javed@lahorehub.pk,2026-03-02,2026-03-04,5,97.00,485.00,Standard,Credit Card,Completed
TXN-9015,CUST-1018,danish.q@indusops.pk,2026-03-05,2026-03-07,2,72.50,145.00,Standard,Credit Card,Completed
TXN-9016,CUST-1031,,2026-03-08,2026-03-10,5,140.00,700.00,Enterprise,Wire,Completed
TXN-9017,CUST-1050,ibrahim.k@crescent.ae,2026-03-11,2026-03-13,1,240.00,240.00,Gold,Credit Card,Completed
TXN-9018,CUST-1050,ibrahim.k@crescent.ae,2026-03-11,2026-03-13,1,240.00,240.00,Gold,Credit Card,Completed
TXN-9019,CUST-1018,danish.q@indusops.pk,2026-03-14,2026-03-16,50,179.00,8950.00,Standard,Credit Card,Completed
TXN-9020,CUST-1099,ghost.buyer@unknown-domain,2026-03-17,2026-03-19,2,85.00,170.00,Standard,Credit Card,Completed
TXN-9021,CUST-1001,amina.tariq@atlasretail.pk,03/19/2026,2026-03-21,-3,120.00,-360.00,Enterprise,Credit Card,Completed
TXN-9022,CUST-1024,elena.r@rheinwerk.de,2026-03-22,2026-03-24,4,95.00,490.00,Gold,Credit Card,Completed
TXN-9023,CUST-1005,bilal.m@gulftrade.ae,2026-03-25,2026-03-27,2,200.00,400.00,Gold,Bank Transfer,Completed
TXN-9024,CUST-1031,farhan.s@pacificcloud.us,2026-03-28,2026-03-30,8,140.00,1120.00,Enterprise,Wire,Completed
TXN-9025,CUST-1012,clara.vance@northsea.co.uk,2026-03-29,2026-03-31,3,130.00,390.00,Standard,bank_transfer,Completed`,
  },
  {
    id: 'saas-b2b-subscriptions',
    name: 'SaaS B2B Subscription Renewals',
    subtitle: '20 renewal invoices · Arithmetic billing errors, churned account charges & plan drift',
    primaryFileName: 'subscriptions_fy26.csv',
    referenceFileName: 'accounts_master.csv',
    joinKey: 'account_id',
    referenceCsv: `account_id,company_name,plan,region,status
ACC-201,Karachi Fintech Labs,Enterprise,APAC,Active
ACC-202,Nordic Grid Systems,Pro,EMEA,Active
ACC-203,Redwood Health AI,Enterprise,NA,Active
ACC-204,Delta Logistics Co,Starter,APAC,Active
ACC-205,Solstice Media,Pro,EMEA,Active
ACC-206,Vertex Robotics,Enterprise,NA,Active
ACC-207,Pinnacle Retail,Pro,APAC,Active
ACC-208,Legacy Telecom Ltd,Starter,EMEA,Churned`,
    primaryCsv: `subscription_id,account_id,billing_email,contract_start,renewal_date,seats,price_per_seat,discount_pct,invoice_total,plan,status
SUB-401,ACC-201,finance@karachifintech.io,2025-01-15,2026-01-15,50,80,10,3600,Enterprise,Active
SUB-402,ACC-202,ap@nordicgrid.eu,2025-02-01,2026-02-01,20,45,0,900,Pro,Active
SUB-403,ACC-203,billing@redwoodhealth.ai,2025-02-10,2026-02-10,120,80,15,8160,Enterprise,Active
SUB-404,ACC-204,ops@deltalogistics.pk,2025-02-20,2026-02-20,10,25,0,250,Starter,Active
SUB-405,ACC-205,accounts@solsticemedia.co.uk,2025-03-01,2026-03-01,35,45,5,1950,pro-tier,Active
SUB-406,ACC-206,finance@vertexrobotics.com,2026-04-01,2026-03-10,80,80,10,5760,Enterprise,Active
SUB-407,ACC-207,billing@pinnacleretail.sg,2025-03-15,2026-03-15,25,45,0,1125,Pro,Active
SUB-408,ACC-208,ap@legacytelecom.eu,2025-03-18,2026-03-18,15,25,0,375,Starter,Active
SUB-409,ACC-201,finance@karachifintech.io,2025-03-20,2026-03-20,50,80,10,3600,enterprise,Active
SUB-410,ACC-202,,2025-03-22,2026-03-22,20,45,115,900,Pro,Active
SUB-411,ACC-203,billing@redwoodhealth.ai,2025-03-24,2026-03-24,120,80,15,8160,Enterprise,Active
SUB-412,ACC-204,ops@deltalogistics.pk,03/26/2026,2026-03-26,12,25,0,300,Starter,Active
SUB-413,ACC-205,accounts@solsticemedia.co.uk,2025-03-27,2026-03-27,35,45,5,1496.25,Pro,Active
SUB-414,ACC-206,finance@vertexrobotics.com,2025-03-28,2026-03-28,80,80,10,5760,ENTERPRISE_PLAN,Active
SUB-415,ACC-207,billing@pinnacleretail.sg,2025-03-29,2026-03-29,25,45,0,1125,Pro,Cancelled
SUB-416,ACC-201,finance@karachifintech.io,2025-03-30,2026-03-30,55,80,10,3960,Enterprise,Active
SUB-417,ACC-202,ap@nordicgrid.eu,2025-03-31,2026-03-31,20,45,0,900,Pro,Active
SUB-418,ACC-203,billing@redwoodhealth.ai,2025-04-01,2026-04-01,125,80,15,8500,Enterprise,Active
SUB-419,ACC-204,ops@deltalogistics.pk,2025-04-02,2026-04-02,10,25,0,250,Starter,Active
SUB-420,ACC-205,accounts@solsticemedia.co.uk,2025-04-03,2026-04-03,35,45,5,1496.25,Pro,Active`,
  },
  {
    id: 'supply-chain-shipments',
    name: 'Supply Chain & Freight Shipments',
    subtitle: '22 freight manifests · Decommissioned hubs, timeline reversals & conflicting duplicate IDs',
    primaryFileName: 'shipments_apac.csv',
    referenceFileName: 'warehouses_master.csv',
    joinKey: 'warehouse_id',
    referenceCsv: `warehouse_id,hub_city,region,status
WH-ISB-01,Islamabad,SouthAsia,Active
WH-KHI-02,Karachi,SouthAsia,Decommissioned
WH-DXB-01,Dubai,MENA,Active
WH-SIN-01,Singapore,SEA,Active`,
    primaryCsv: `tracking_id,warehouse_id,region,dispatch_date,delivery_date,weight_kg,total_cost,carrier_tier,status
TRK-4401,WH-ISB-01,SouthAsia,2026-01-05,2026-01-08,140,420,Express,Delivered
TRK-4402,WH-DXB-01,MENA,2026-01-11,2026-01-14,210,630,Standard,Delivered
TRK-4402,WH-DXB-01,MENA,2026-01-11,2026-01-14,285,630,Standard,Delivered
TRK-4403,WH-SIN-01,SEA,2026-01-18,2026-01-21,165,495,Express,Delivered
TRK-4404,WH-ISB-01,SouthAsia,2026-02-03,2026-02-06,120,360,Standard,Delivered
TRK-4405,WH-DXB-01,MENA,2026-02-09,2026-02-12,190,570,Express,Delivered
TRK-4406,WH-SIN-01,SEA,2026-02-16,2026-02-14,155,465,Standard,Delivered
TRK-4407,WH-KHI-02,SouthAsia,2026-03-01,2026-03-04,175,525,Express,InTransit
TRK-4408,WH-ISB-01,MENA,2026-03-02,2026-03-05,130,390,Standard,Delivered
TRK-4409,WH-DXB-01,MENA,2026-03-04,2026-03-07,180,540,express,Delivered
TRK-4410,WH-SIN-01,SEA,2026-03-06,2026-03-09,-45,210,Standard,Delivered
TRK-4411,WH-ISB-01,SouthAsia,2026-03-08,2026-03-11,145,435,Standard,Delivered
TRK-4412,WH-DXB-01,MENA,2026-03-10,2026-03-13,200,9850,Express,Delivered
TRK-4413,WH-SIN-01,SEA,2026-03-12,2026-03-15,160,480,Standard,Delivered
TRK-4414,WH-ISB-01,SouthAsia,2026-03-14,2026-03-17,135,405,Express,Delivered
TRK-4415,WH-DXB-01,MENA,2026-03-16,2026-03-19,170,510,Standard,Delivered
TRK-4416,WH-SIN-01,SEA,2026-03-18,2026-03-21,150,450,Express,Delivered
TRK-4417,WH-ISB-01,SouthAsia,2026-03-20,2026-03-23,125,375,Standard,Delivered
TRK-4418,WH-DXB-01,MENA,2026-03-22,2026-03-25,195,585,Express,Delivered
TRK-4419,WH-SIN-01,SEA,2026-03-24,2026-03-27,155,465,Standard,Delivered
TRK-4420,WH-ISB-01,SouthAsia,2026-03-26,2026-03-29,140,420,Standard,Delivered
TRK-4421,WH-DXB-01,MENA,2026-03-28,2026-03-31,185,555,Express,Delivered`,
  },
];
