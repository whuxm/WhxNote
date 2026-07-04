---
title: 基于Supabase建立数据库
summary: 记录使用Supabase建立数据库的过程
tags: [教程]
date: 2026-07-03
---



## 1.创建Supabase，并创建项目
进入[Supabase](https://supabase.com/)，登录并创建即可
## 2.使用SQL editor快速建立Query

- 建立raw_items、processed_items、daily_reports三张表格
  
 | 表名 | 作用 |
 | :-: | :-: |
 |raw_items         | 原始抓取 |
 |processed_items   | 存AI总结内容|
 |daily_reports     | 用于网页直接能获取并使用|

建立代码，进入SQL Editor输入并执行：
![Supabase_build-p0-20260703-0948](/notes/Supabase_build/Supabase_build-1783086575017.png)

```SQL
create table raw_items (
  id bigint generated always as identity primary key,
  title text not null,
  url text not null,
  source text not null,
  abstract text,
  keyword text,
  published_at timestamptz,
  created_at timestamptz default now()
);

create table processed_items (
  id bigint generated always as identity primary key,
  raw_id bigint references raw_items(id) on delete cascade,
  summary text,
  innovation text,
  relevance_score int,
  application_hint text,
  importance_score int,
  tags text[],
  created_at timestamptz default now()
);

create table daily_reports (
  id bigint generated always as identity primary key,
  date date unique not null,
  morning_brief text,
  noon_knowledge text,
  quote text,
  created_at timestamptz default now()
);
```

## 从Project Settings获取API

获取：
SUPABASE_URL
SUPABASE_ANON_KEY

![Supabase_build-拍-20260703-0959](/notes/Supabase_build/Supabase_build-1783086596981.png)
![Supabase_build-p2-20260703-0958](/notes/Supabase_build/Supabase_build-1783086606326.png)
 →