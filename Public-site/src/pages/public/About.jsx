import React from 'react'
import { motion } from 'framer-motion'
import { Target, Users, Search, FileCheck2, BookOpen, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import PublicLayout from '../../layouts/PublicLayout'

const fadeInUp = {
  initial: { opacity: 0, y: 20 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true },
  transition: { duration: 0.6 }
}

export default function About() {
  const features = [
    { icon: Search, title: 'Marks in seconds', desc: 'Search with a registration number to see published results. Parents and partners can search too, no account needed.' },
    { icon: FileCheck2, title: 'Verified transcripts', desc: 'Download an official PDF transcript with a QR code that anyone can use to confirm it is genuine.' },
    { icon: BookOpen, title: 'Learning materials', desc: 'Find the videos, documents and resources your trainers share for each course.' },
    { icon: ShieldCheck, title: 'Safe records', desc: 'Only approved faculty admins can publish marks, and each admin works only with their own faculty.' },
  ]

  return (
    <PublicLayout>
      <div className="max-w-7xl mx-auto px-6 lg:px-12 py-20">
        <motion.div {...fadeInUp} className="max-w-3xl mb-24">
          <h1 className="text-4xl md:text-6xl font-display font-extrabold mb-8 tracking-tight">About <span className="text-accent">eNOTA Portal</span></h1>
          <p className="text-xl text-white/70 leading-relaxed font-light">
            eNOTA Portal is the online home for trainee results. It brings marks, transcripts and course materials together in one place for trainees in Filmmaking and Video Production, Multimedia Production and other programmes, primarily from NAD CLASS and KSP RWANDA.
          </p>
        </motion.div>

        <div className="grid lg:grid-cols-2 gap-20 items-start mb-32">
          <motion.div {...fadeInUp} className="glass p-10 rounded-3xl border border-white/5 space-y-10">
            <div>
              <h2 className="text-2xl font-display font-bold mb-6 text-accent flex items-center gap-3">
                <Target size={24} aria-hidden="true" /> Our Purpose
              </h2>
              <p className="text-muted leading-relaxed">
                To give every trainee quick, reliable access to their results, and to give parents, partners and employers a simple way to check them. No paperwork, no waiting.
              </p>
            </div>
            <div>
              <h2 className="text-2xl font-display font-bold mb-6 text-accent flex items-center gap-3">
                <Users size={24} aria-hidden="true" /> Who It Serves
              </h2>
              <p className="text-muted leading-relaxed">
                Trainees follow their progress across every module of their programme. Trainers and faculty admins publish marks and share materials. Families and partners can confirm results with a registration number.
              </p>
            </div>
          </motion.div>

          <div className="space-y-12">
            <motion.h2 {...fadeInUp} className="text-3xl font-display font-bold tracking-tight">What You Can <span className="text-primary-light">Do Here</span></motion.h2>
            <div className="grid sm:grid-cols-2 gap-6">
              {features.map(({ icon: Icon, title, desc }, idx) => (
                <motion.div
                  key={title}
                  {...fadeInUp}
                  transition={{ delay: idx * 0.1 }}
                  className="p-6 glass rounded-2xl border border-white/5 hover:border-accent/30 transition-all group"
                >
                  <div className="w-10 h-10 rounded-full bg-accent/10 flex items-center justify-center text-accent mb-4 group-hover:bg-accent group-hover:text-background transition-colors">
                    <Icon size={20} aria-hidden="true" />
                  </div>
                  <h3 className="font-bold mb-2 group-hover:text-accent transition-colors">{title}</h3>
                  <p className="text-xs text-muted leading-relaxed">{desc}</p>
                </motion.div>
              ))}
            </div>
          </div>
        </div>

        <motion.div
          {...fadeInUp}
          className="relative rounded-[40px] overflow-hidden bg-gradient-to-br from-primary to-background p-12 lg:p-20 text-center"
        >
          <div className="absolute top-0 right-0 w-96 h-96 bg-accent/20 blur-[120px] rounded-full -mr-20 -mt-20"></div>
          <motion.h2
            {...fadeInUp}
            className="text-3xl md:text-5xl font-display font-extrabold mb-8 relative z-10"
          >
            Your Results, Always Within Reach
          </motion.h2>
          <p className="text-muted max-w-2xl mx-auto mb-12 relative z-10">
            eNOTA Portal is published by NAD NETWORKS. Check your marks now, or create an account to download your transcript and reach your materials.
          </p>
          <div className="relative z-10 flex flex-wrap justify-center gap-4">
            <Link to="/marks" className="btn-primary px-12 py-4 inline-block">Check Your Marks</Link>
            <Link to="/register" className="btn-outline px-12 py-4 inline-block">Create an Account</Link>
          </div>
        </motion.div>
      </div>
    </PublicLayout>
  )
}
